/**
 * Owns asynchronous preparation and the synchronous commit of one render.
 * Superseded work may finish, but cannot mutate the view or its loading/error
 * state. This does not abort preparation: each promise remains observed.
 */
export function createRenderCoordinator() {
  let generation = 0;
  let pending = false;
  let disposed = false;

  const current = token => !disposed && token === generation;
  const skipped = () => ({ status: disposed ? 'disposed' : 'superseded' });

  // Error reporting is itself application code. A failing reporter must not
  // turn an already handled render failure into an unhandled rejection.
  function report(token, onError, error) {
    if (!current(token)) return;
    try { onError?.(error); } catch { /* The run still returns failed. */ }
  }

  async function run({ prepare, commit, onError, onSettled }) {
    if (disposed) return { status: 'disposed' };
    const token = ++generation;
    pending = true;
    let status = 'committed';
    try {
      const value = await prepare();
      if (!current(token)) return skipped();
      // isPending describes preparation, not commit or notification callbacks.
      pending = false;
      commit(value);
    } catch (error) {
      if (!current(token)) return skipped();
      pending = false;
      status = 'failed';
      report(token, onError, error);
    }

    // commit/onError may synchronously start another run. Never settle that
    // newer render from an older callback or clear its preparation flag.
    if (current(token)) {
      try { onSettled?.(); }
      catch (error) {
        status = 'failed';
        report(token, onError, error);
      }
    }
    return { status };
  }

  function invalidate() {
    generation += 1;
    pending = false;
  }

  function dispose() {
    disposed = true;
    invalidate();
  }

  return { run, invalidate, dispose, isPending: () => pending };
}
