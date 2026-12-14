# Diamond shimmer (removed 2026-12-14)

Clint asked to remove the idle shimmer on the wedding ring's diamond ("i think remove the shimmer rather").

What it was: while the ring was on screen (and the tab visible, and reduced motion off), a slow loop turned the
HDRI inside the stone only (0.11 rad/s, 30 fps on phones), so the facets kept flashing even when the visitor
wasn't scrolling. The diamond itself (ray-traced refraction, bounces, fire) is unchanged and still sparkles as
the ring turns on scroll and drag.

Restore: the last version with the shimmer is commit `ed35c16` on main, the commit before this
removal ("Smooth the wedding ring's scroll on phones: one draw per frame"). Bring back from it:
- `frontend/src/components/ring/RingRenderer.js`: `SHIMMER_SPEED`, `startShimmer()` / `stopShimmer()`, the
  `this.shimmer` term in `render()`, `this.onReady?.()` and `stopShimmer()` in `dispose()`;
- `frontend/src/components/ring/RingCanvas.jsx`: the IntersectionObserver / visibilitychange `sync` block.
Run `git log --oneline -- frontend/src/components/ring` to find it.
