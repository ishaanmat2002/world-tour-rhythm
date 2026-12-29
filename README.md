# World Tour Rhythm

A browser rhythm game built and shipped as a single-page web app. Play six venues, hit notes in four lanes, answer music trivia between songs, then switch to Guitar Mode for full-song charts.

## What it does
- Tour mode: six 3D venues (Three.js/WebGL), four-lane rhythm gameplay, hold notes, combo scoring, spotlight hints, and trivia questions answered with the same controls.
- Guitar Mode: full-song charts at three difficulties (Chill / Rockstar / Legend), practice speed, strum input on keyboard or touch.
- Custom songs: upload any audio file and the game analyses it entirely in your browser (onset detection across frequency bands, BPM estimation, chart generation at three difficulties). No audio leaves the device.
- Cozy Kitchen: a second game mode in `cooking.html`. Walk a chef around a warm 3D home kitchen and living room, fetch ingredients, wash, chop, cook, plate and serve nine home recipes, with a step-walking cat and generative calm piano music.

## Tech
- Vanilla JavaScript, WebGL via Three.js, Web Audio API for playback and analysis.
- Static site with no build step: `index.html` plus `assets/music-*.js` (embedded generated loops, split out for GitHub upload limits). `custom-song.js` is the readable source of the custom-song analysis module. `cooking.html` is self-contained apart from the Three.js CDN.
- Built-in tracks in this public version are original generated loops matched to each venue's tempo and key, so the game is playable without any licensed music.

## Trade-offs
- Originally shipped as one inlined HTML file to remove hosting/CORS failures on phones; this public repo splits the music data into asset scripts.
- Custom-song charting uses lightweight onset/BPM analysis instead of a server-side model: it runs instantly and privately on-device, at the cost of chart quality on complex mixes.
- Mobile first: touch lanes, landscape prompts and reduced pixel ratio on coarse pointers, trading some visual fidelity for frame rate.

## Run it
Serve the folder with any static server, e.g. `python3 -m http.server`, and open `index.html` for the rhythm game or `cooking.html` for Cozy Kitchen. Or open the files directly in a browser.
