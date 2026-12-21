import test from 'node:test';
import assert from 'node:assert/strict';
import { groupProjects, unseen } from '../lib/seen.js';

const NOW = 1_000_000_000_000, H = 3_600_000;
const p = (id, extra = {}) => ({ id, label: id, cwd: `/x/${id}`, ...extra });
const s = (id, project, state, ago, extra = {}) => ({ id, project, state, updated: NOW - ago, ...extra });
const ids = (list) => list.map((x) => x.id);

test('a favourite with no sessions is on top', () => {
  assert.deepEqual(ids(groupProjects([p('a'), p('b', { fav: true })], [], {}, NOW).top), ['b']);
});

test('a done chat lifts its project until it is seen after it finished', () => {
  const projects = [p('a')], sessions = [s('c1', 'a', 'done', H)];
  assert.deepEqual(ids(groupProjects(projects, sessions, {}, NOW).top), ['a']);
  assert.deepEqual(ids(groupProjects(projects, sessions, { c1: NOW - H + 1 }, NOW).top), []);
  assert.equal(unseen(sessions[0], { c1: NOW - 2 * H }, NOW), true, 'seen before it finished');
});

test('a done chat 25h old does not lift its project', () => {
  assert.deepEqual(ids(groupProjects([p('a')], [s('c1', 'a', 'done', 25 * H)], {}, NOW).top), []);
});

test('working and waiting projects come after favourites, latest first', () => {
  const g = groupProjects([p('a'), p('b'), p('f', { fav: true })], [s('1', 'a', 'working', 3 * H), s('2', 'b', 'needs', H)], {}, NOW);
  assert.deepEqual(ids(g.top), ['f', 'b', 'a']);
});

test('with 5 idle projects, recent is the 3 latest and the rest go by name', () => {
  const projects = ['e', 'd', 'c', 'b', 'a'].map((id) => p(id));
  const sessions = [s('1', 'a', 'idle', 5 * H), s('2', 'b', 'idle', H), s('3', 'c', 'idle', 2 * H), s('4', 'd', 'idle', 4 * H), s('5', 'e', 'idle', 3 * H)];
  const g = groupProjects(projects, sessions, {}, NOW);
  assert.deepEqual(ids(g.recent), ['b', 'c', 'e']);
  assert.deepEqual(ids(g.rest), ['a', 'd']);
});

test('a hidden project appears only in hidden', () => {
  const g = groupProjects([p('h', { hidden: true, fav: true })], [s('1', 'h', 'working', H)], {}, NOW);
  assert.deepEqual([g.top, g.recent, g.rest].map(ids), [[], [], []]);
  assert.deepEqual(ids(g.hidden), ['h']);
});

test("sessions in project 'none' (or a gone one) go in other", () => {
  const g = groupProjects([p('a')], [s('1', 'none', 'idle', H), s('2', 'zz', 'idle', H), s('3', 'a', 'idle', H)], {}, NOW);
  assert.deepEqual(ids(g.other), ['1', '2']);
});
