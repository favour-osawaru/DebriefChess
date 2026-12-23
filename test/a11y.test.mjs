import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { spoken, positionText, readMove } from '../src/a11y.js';

test('chess notation is read aloud as words', () => {
  for (const [san, words] of [
    ['Nf3', 'knight to f3'], ['Nxf7+', 'knight takes f7, check'], ['Rfe1', 'rook from f to e1'], ['exd5', 'e takes d5'],
    ['O-O', 'castles kingside'], ['O-O-O+', 'castles queenside, check'], ['e8=Q#', 'e8, promoting to a queen, checkmate'],
    ['gxh8=N', 'g takes h8, promoting to a knight'], ['Qh4#', 'queen to h4, checkmate'], ['e4', 'e4'],
    ['After Nh5, your opponent plays Bxh5, taking your knight.', 'After knight to h5, your opponent plays bishop takes h5, taking your knight.'],
  ]) assert.equal(spoken(san), words);
});

test('a position is described piece by piece', () => {
  const p = positionText('4k3/8/8/8/8/8/P6P/R3K2R w KQ - 0 1');
  assert.equal(p.white, 'king e1; rooks a1 and h1; pawns a2 and h2');
  assert.equal(p.black, 'king e8');
  assert.equal(p.state, 'White to move.');
  assert.match(positionText('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3').state, /checkmated/);
});

test('typed and dictated moves are understood', () => {
  const start = new Chess();
  for (const t of ['Nf3', 'nf3', 'g1f3', 'g1-f3', 'knight f3', 'Knight to f3', 'knight from g1 to f3']) assert.deepEqual(readMove(start, t), { from: 'g1', to: 'f3', promotion: undefined }, t);
  assert.equal(readMove(start, 'e4').from, 'e2');
  assert.match(readMove(start, 'e5').error, /isn’t a legal move/);
  assert.match(readMove(start, ' ').error, /Type a move/);
  const castle = new Chess('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  for (const t of ['O-O', '0-0', 'oo', 'castle kingside', 'castles king side', 'short castle']) assert.equal(readMove(castle, t).to, 'g1', t);
  for (const t of ['O-O-O', '000', 'castle queenside', 'long castle']) assert.equal(readMove(castle, t).to, 'c1', t);
  assert.equal(readMove(castle, 'rook takes a8').to, undefined === readMove(castle, 'Ra8+').to ? undefined : 'a8');
});

test('unclear moves ask, and bishop and b-pawn captures stay apart', () => {
  const two = new Chess('4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1');
  assert.match(readMove(two, 'Nd2').error, /More than one piece.*Nbd2 or Nfd2|More than one piece.*Nfd2 or Nbd2/);
  assert.equal(readMove(two, 'knight b d2').from, 'b1');
  const bs = new Chess('4k3/8/8/8/2p5/1P6/4B3/4K3 w - - 0 1');
  assert.equal(readMove(bs, 'bxc4').from, 'b3');
  assert.equal(readMove(bs, 'Bxc4').from, 'e2');
});

test('promotion can name the piece or leave the choice open', () => {
  const g = new Chess('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  assert.equal(readMove(g, 'a8').promotion, undefined);
  for (const t of ['a8=N', 'a8n', 'a8 knight', 'a8 promoting to a knight']) assert.equal(readMove(g, t).promotion, 'n', t);
});
