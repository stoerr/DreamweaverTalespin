DreamweaverTalespin story server
========================

Requirements
------------
- Node.js 12 or newer (no npm install needed)
- An OpenAI API key for story generation and text-to-speech

Setup
-----
1. Unzip the distribution and note its folder (called DREAMWEAVERTALESPIN_HOME below).
2. Create a working directory for your stories and enter it:

       mkdir -p ~/DreamweaverTalespin-data && cd ~/DreamweaverTalespin-data

3. Copy the example configuration into it and edit it:

       cp DREAMWEAVERTALESPIN_HOME/server.conf.example ./server.conf

4. Export your OpenAI key in the environment that starts the server:

       export OPENAI_API_KEY=sk-...

Run
---
Run these from the working directory (the one containing server.conf):

    DREAMWEAVERTALESPIN_HOME/bin/start.sh     # start in the background
    DREAMWEAVERTALESPIN_HOME/bin/stop.sh      # stop it

Output goes to ./logs/dreamweaver.log and the PID to ./logs/dreamweaver.pid.
To run it in the foreground instead: node DREAMWEAVERTALESPIN_HOME/storyserver/server.js

Importing a story
-----------------
    DREAMWEAVERTALESPIN_HOME/bin/uploadstory.sh <file|-> [slug]

Reads url/port and importToken from server.conf in the current directory.
