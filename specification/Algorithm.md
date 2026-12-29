# Textgenerierung einer Geschichte

Die SPA und der Story-Server erzeugen die Gliederung in zwei Requests. Zuerst entsteht das Buchkonzept, dann der Kapitelplan. Danach erhält jedes benötigte Kapitel einen eigenen Request für seinen Fließtext. Der [DOT-Graph](StoryGeneration.dot) zeigt die Feldreihenfolge und die Übergaben zwischen den Requests.

## 1. Buchkonzept

Aus dem Story-Prompt, der gewünschten Sprache und dem [Systemprompt für die Gliederung](../docs/prompts/outline.md) entsteht das Buchkonzept. Die SPA ergänzt dabei einen zufällig ausgewählten Anstoß zur Ideenfindung. Beide Anwendungen verwenden denselben Ausschnitt des [Outline-Schemas](../docs/schemas/story-outline.schema.json).

| Reihenfolge | Feld | Inhalt |
| --- | --- | --- |
| 1 | `title` | Buchtitel |
| 2 | `subtitle` | Untertitel |
| 3 | `desiredLastingImpact` | Was emotional und gedanklich nachwirken soll |
| 4 | `uniqueSellingProposition` | Was das Buch von vergleichbaren Werken unterscheidet |
| 5 | `fictionalEnthusiasticReaderReview` | Fiktive Rezension eines begeisterten Lesers |
| 6 | `fictionalLiteraryAwardJuryStatement` | Fiktive Würdigung durch eine Literaturpreisjury |
| 7 | `emotionalArc` | Die emotionalen Phasen beim Lesen |
| 8 | `readerExpectations` | Erwartungen und ihre Erfüllung, Überbietung oder bewusste Durchkreuzung |
| 9 | `unforgettableKeyScenes` | Konkrete Szenen, die in Erinnerung bleiben sollen |
| 10 | `description` | Kurzbeschreibung in zwei bis drei Sätzen |
| 11 | `storyDetails` | Ausführliche Handlung mit Schauplatz, Konflikt, Wendepunkten, Figurenentwicklung und Auflösung |
| 12 | `characters[]` | Je Figur zuerst `name`, dann `description` und dann `characterDetails` |

Structured Outputs gibt die Schlüssel in der Reihenfolge des Schemas aus. Innerhalb einer Antwort hat jedes Feld den bereits ausgegebenen Text als impliziten Kontext. Im Graphen zeigen gestrichelte Kanten auf das jeweils nächste Feld im selben Request. [OpenAI-Dokumentation zu Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs#key-ordering)

## 2. Kapitelplan

Der zweite Request enthält den ursprünglichen Story-Prompt und sämtliche Buchdaten aus dem ersten Request. Er verteilt emotionale Phasen, Schlüsselszenen und erwartete Wendungen auf konkrete Kapitel. Je Kapitel liefert er `chaptertitle`, `chaptershortdescription` und `chapterdetails` in Lesereihenfolge. Die Kapitelbeschreibungen konkretisieren, wie sich die Ziele des Buchkonzepts in der Handlung erfüllen.

Die SPA speichert die vollständige Gliederung im Story-Zustand, der Server in `outline.json`. Beide zeigen die sieben Felder unter **Book concept** auf zwei Ebenen zum Aufklappen. Eine bereits gespeicherte oder hochgeladene Gliederung kann direkt als Ausgangspunkt für Kapiteltexte dienen. Wenn der Server auf eine freie Modellausgabe zurückfällt, bittet er per Prompt um dieselben JSON-Felder für die betroffene Stufe.

## 3. Ein Fließtext-Request pro Kapitel

Für Kapitel *n* wird der Request in dieser Reihenfolge aufgebaut:

1. **Systemnachricht.** Der [Kapitel-Systemprompt](../docs/prompts/chapter.md), die Sprache, der ursprüngliche Story-Prompt und der verfügbare Buchkontext. Dazu gehören die sieben Konzeptfelder, Titel, Untertitel, Kurzbeschreibung, `storyDetails` und die Figuren mit ihren Beschreibungen und `characterDetails`.
2. **Vorgeschichte als Nachrichtenpaare.** SPA und Server verwenden für jedes frühere Kapitel in Lesereihenfolge Titel und Kurzbeschreibung als User-Nachricht und den vorhandenen Fließtext als darauffolgende Assistant-Nachricht.
3. **Zielkapitel als letzte User-Nachricht.** Titel, Kurzbeschreibung und die vorhandenen `chapterdetails` des Kapitels *n* liefern den konkreten Schreibauftrag.
4. **Antwort.** Der Request liefert den Fließtext des Kapitels. Die SPA speichert ihn als `chapterText`. Der Server speichert eine Markdown-Datei mit Kapiteltitel, Kurzbeschreibung und Fließtext.

Ein Auftrag für Kapitel 5 füllt fehlende Kapitel 1 bis 4 der Reihe nach auf und verwendet bereits vorhandene Texte. Jeder erfolgreiche Text steht folgenden Kapitel-Requests als Kontext zur Verfügung. Beim Lesen können Kapitel im Hintergrund vorbereitet werden.

## 4. Änderungen im Story-Chat

Der Chat in der SPA erhält einen aktuellen Schnappschuss der Gliederung und die Nachricht des Nutzers. Mit **Include chapter texts** enthält der Schnappschuss auch die bereits vorhandenen Kapiteltexte. `change_element` ersetzt ein ganzes Feld. `replace_in_element` ersetzt exakten Text innerhalb eines Feldes. Fehlt der Suchtext, schlägt der Aufruf fehl. Mit `unique: true` muss der Suchtext genau einmal vorkommen. Mit `unique: false` werden alle Vorkommen ersetzt.

Mehrere Änderungen können in derselben Modellantwort stehen. Die SPA wendet sie in der gelieferten Reihenfolge an. Spätere Requests im selben Chatlauf erhalten die Werkzeugergebnisse im Nachrichtenverlauf. Die Reihenfolge der Felder einer neuen Gliederung setzt dagegen das Outline-Schema fest.
