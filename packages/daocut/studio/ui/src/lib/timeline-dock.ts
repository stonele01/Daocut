export interface TimelineDockSnapshot {
  sourceOpen: boolean;
  filmOpen: boolean;
}

export interface TimelineDockState {
  sourceOpen: boolean;
  filmOpen: boolean;
  minimized: boolean;
  restoreSnapshot: TimelineDockSnapshot | null;
}

export function createTimelineDockState(
  initial: Partial<Pick<TimelineDockState, 'sourceOpen' | 'filmOpen' | 'minimized'>> = {},
): TimelineDockState {
  const sourceOpen = initial.sourceOpen ?? true;
  const filmOpen = initial.filmOpen ?? true;
  const minimized = initial.minimized ?? false;
  return {
    sourceOpen,
    filmOpen,
    minimized,
    restoreSnapshot: minimized ? { sourceOpen, filmOpen } : null,
  };
}

export function toggleSourceDock(state: TimelineDockState): TimelineDockState {
  if (state.minimized) {
    return {
      sourceOpen: true,
      filmOpen: state.filmOpen,
      minimized: false,
      restoreSnapshot: null,
    };
  }
  return {
    ...state,
    sourceOpen: !state.sourceOpen,
  };
}

export function toggleFilmDock(state: TimelineDockState): TimelineDockState {
  if (state.minimized) {
    return {
      sourceOpen: state.sourceOpen,
      filmOpen: true,
      minimized: false,
      restoreSnapshot: null,
    };
  }
  return {
    ...state,
    filmOpen: !state.filmOpen,
  };
}

export function setFilmDockOpen(state: TimelineDockState, open: boolean): TimelineDockState {
  if (open) {
    return {
      sourceOpen: state.minimized ? (state.restoreSnapshot?.sourceOpen ?? state.sourceOpen) : state.sourceOpen,
      filmOpen: true,
      minimized: false,
      restoreSnapshot: null,
    };
  }
  return {
    ...state,
    filmOpen: false,
  };
}

export function minimizeAllTimelines(state: TimelineDockState): TimelineDockState {
  const snapshot: TimelineDockSnapshot = state.sourceOpen || state.filmOpen
    ? { sourceOpen: state.sourceOpen, filmOpen: state.filmOpen }
    : { sourceOpen: true, filmOpen: true };
  return {
    ...state,
    minimized: true,
    restoreSnapshot: snapshot,
  };
}

export function restoreAllTimelines(state: TimelineDockState): TimelineDockState {
  const snapshot = state.restoreSnapshot;
  const fallback = state.sourceOpen || state.filmOpen
    ? { sourceOpen: state.sourceOpen, filmOpen: state.filmOpen }
    : { sourceOpen: true, filmOpen: true };
  const resolved = snapshot && (snapshot.sourceOpen || snapshot.filmOpen) ? snapshot : fallback;
  return {
    sourceOpen: resolved.sourceOpen,
    filmOpen: resolved.filmOpen,
    minimized: false,
    restoreSnapshot: null,
  };
}
