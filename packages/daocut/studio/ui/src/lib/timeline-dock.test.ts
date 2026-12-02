import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTimelineDockState,
  minimizeAllTimelines,
  restoreAllTimelines,
  setFilmDockOpen,
  toggleFilmDock,
  toggleSourceDock,
} from './timeline-dock.ts';

test('bottom timelines toggle independently between open and collapsed', () => {
  let state = createTimelineDockState();
  assert.deepEqual(state, { sourceOpen: true, filmOpen: true, minimized: false, restoreSnapshot: null });

  state = toggleSourceDock(state);
  assert.equal(state.sourceOpen, false);
  assert.equal(state.filmOpen, true);
  assert.equal(state.minimized, false);

  state = toggleFilmDock(state);
  assert.equal(state.sourceOpen, false);
  assert.equal(state.filmOpen, false);
  assert.equal(state.minimized, false);

  state = toggleSourceDock(state);
  assert.equal(state.sourceOpen, true);
  assert.equal(state.filmOpen, false);
});

test('minimizeAllTimelines captures snapshot and restoreAllTimelines restores exact states', () => {
  let state = createTimelineDockState({ sourceOpen: true, filmOpen: false });
  state = minimizeAllTimelines(state);
  assert.equal(state.minimized, true);
  assert.deepEqual(state.restoreSnapshot, { sourceOpen: true, filmOpen: false });

  state = restoreAllTimelines(state);
  assert.equal(state.minimized, false);
  assert.equal(state.sourceOpen, true);
  assert.equal(state.filmOpen, false);
  assert.equal(state.restoreSnapshot, null);
});

test('minimizing when both tracks are already collapsed still restores both open', () => {
  let state = createTimelineDockState({ sourceOpen: false, filmOpen: false });
  state = minimizeAllTimelines(state);
  assert.equal(state.minimized, true);
  assert.deepEqual(state.restoreSnapshot, { sourceOpen: true, filmOpen: true });

  state = restoreAllTimelines(state);
  assert.equal(state.minimized, false);
  assert.equal(state.sourceOpen, true);
  assert.equal(state.filmOpen, true);
});

test('ProjectLayoutMenu opening film timeline un-minimizes floating pill cleanly', () => {
  let state = createTimelineDockState({ sourceOpen: true, filmOpen: true });
  state = minimizeAllTimelines(state);
  state = setFilmDockOpen(state, true);
  assert.equal(state.minimized, false);
  assert.equal(state.filmOpen, true);
  assert.equal(state.sourceOpen, true);
});

test('reload after minimizing with null snapshot preserves persisted open flags instead of forcing both open', () => {
  const reloaded = createTimelineDockState({ sourceOpen: true, filmOpen: false, minimized: true });
  // Simulate cold reload where restoreSnapshot ref is cleared but persisted flags remain
  const restored = restoreAllTimelines({ ...reloaded, restoreSnapshot: null });
  assert.deepEqual(restored, { sourceOpen: true, filmOpen: false, minimized: false, restoreSnapshot: null });
});
