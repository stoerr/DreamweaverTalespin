# Textgenerierung einer Geschichte

Die SPA und der Story-Server erzeugen zuerst eine Gliederung für die ganze Geschichte. Danach erhält jedes benötigte Kapitel einen eigenen Request für seinen Fließtext. Der [DOT-Graph](StoryGeneration.dot) zeigt die Feldreihenfolge und die Übergaben zwischen den Requests.

## 1. Gliederung in einem Request

Aus dem Story-Prompt, der gewünschten Sprache und dem [Systemprompt für die Gliederung](../docs/prompts/outline.md) entsteht ein JSON-Objekt nach dem gemeinsamen [Outline-Schema](../docs/schemas/story-outline.schema.json). Die SPA ergänzt beim Erzeugen der Gliederung einen zufällig ausgewählten Anstoß zur Ideenfindung.

| Reihenfolge | Feld | Inhalt |
| --- | --- | --- |
| 1 | `title` | Buchtitel |
| 2 | `subtitle` | Untertitel |
| 3 | `description` | Kurzbeschreibung in zwei bis drei Sätzen |
| 4 | `storyDetails` | Ausführliche Handlung mit Schauplatz, Konflikt, Wendepunkten, Figurenentwicklung und Auflösung |
| 5 | `characters[]` | Je Figur zuerst `name`, dann `description` und dann `characterDetails` |
| 6 | `chapters[]` | In Lesereihenfolge. Je Kapitel zuerst `chaptertitle`, dann `chaptershortdescription` und dann `chapterdetails` |

Structured Outputs gibt die Schlüssel in der Reihenfolge des Schemas aus. Innerhalb dieser Antwort hat jedes Feld den bereits ausgegebenen Text als impliziten Kontext. Im Graphen zeigt eine gestrichelte Kante jeweils auf das nächste Feld, auch am Übergang zur nächsten Figur oder zum nächsten Kapitel der Gliederung. Die Kanten bilden die Ausgabereihenfolge ab. Der gesamte Block entsteht in einem Aufruf. [OpenAI-Dokumentation zu Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs#key-ordering)

Die SPA speichert die Gliederung im Story-Zustand, der Server in `outline.json`. Eine gespeicherte oder hochgeladene Gliederung kann direkt als Ausgangspunkt für Kapiteltexte dienen. Wenn der Server auf eine freie Modellausgabe zurückfällt, gilt die Schema-Reihenfolge für diese Ausgabe nicht.

## 2. Ein Fließtext-Request pro Kapitel

Für Kapitel *n* wird der Request in dieser Reihenfolge aufgebaut:

1. **Systemnachricht.** Der [Kapitel-Systemprompt](../docs/prompts/chapter.md), die Sprache, der ursprüngliche Story-Prompt und der verfügbare Buchkontext. Zum Buchkontext gehören Titel, Untertitel, Kurzbeschreibung, `storyDetails` und die Figuren mit ihren Beschreibungen und `characterDetails`.
2. **Vorgeschichte als Nachrichtenpaare.** SPA und Server verwenden für jedes frühere Kapitel in Lesereihenfolge Titel und Kurzbeschreibung als User-Nachricht und den vorhandenen Fließtext als darauffolgende Assistant-Nachricht.
3. **Zielkapitel als letzte User-Nachricht.** Titel, Kurzbeschreibung und die vorhandenen `chapterdetails` des Kapitels *n* liefern den konkreten Schreibauftrag.
4. **Antwort.** Der Request liefert den Fließtext des Kapitels. Die SPA speichert ihn als `chapterText`. Der Server speichert eine Markdown-Datei mit Kapiteltitel, Kurzbeschreibung und Fließtext.

Ein Auftrag für Kapitel 5 füllt fehlende Kapitel 1 bis 4 der Reihe nach auf und verwendet bereits vorhandene Texte. Jeder erfolgreiche Text steht folgenden Kapitel-Requests als Kontext zur Verfügung. Beim Lesen können Kapitel im Hintergrund vorbereitet werden.

## 3. Änderungen im Story-Chat

Der Chat in der SPA erhält einen aktuellen Schnappschuss der Gliederung und die Nachricht des Nutzers. Mit **Include chapter texts** enthält der Schnappschuss auch die bereits vorhandenen Kapiteltexte. Der Chat kann einzelne Felder über `change_element` ändern. Ein Werkzeugaufruf enthält jeweils den Feldpfad und den neuen Text.

Mehrere Änderungen können in derselben Modellantwort stehen. Die SPA wendet sie in der gelieferten Reihenfolge an. Spätere Requests im selben Chatlauf erhalten die Werkzeugergebnisse im Nachrichtenverlauf. Die Reihenfolge der Felder einer neuen Gliederung setzt dagegen das Outline-Schema fest.
