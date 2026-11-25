# Third-party software and assets

| Component | Where | License | Source |
| --- | --- | --- | --- |
| Stockfish 11 (WebAssembly build by nmrugg) | `public/stockfish.js`, `public/stockfish.wasm` | GPLv3, full text in `licenses/stockfish-GPLv3.txt` | https://github.com/nmrugg/stockfish.js (version 11.0.0) and https://github.com/official-stockfish/Stockfish |
| chess.js 1.0.0 | bundled into `public/app.js` | BSD 2-Clause, text in `licenses/chess.js-BSD-2-Clause.txt` | https://github.com/jhlywa/chess.js |
| Chess piece drawings by Colin M.L. Burnett | inside `src/app.js` / `public/app.js` | CC BY-SA 3.0 (one of the licenses listed for them on Wikimedia Commons) | https://commons.wikimedia.org/wiki/Category:SVG_chess_pieces |

Stockfish is shipped unmodified and runs as a separate program in a Web Worker. Its source is linked above and from the site footer. If you plan to charge for Debrief Chess or keep its code closed, get a short legal review of the GPL obligations first.
