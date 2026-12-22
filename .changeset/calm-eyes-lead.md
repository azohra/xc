---
"@azohra/xc.core": minor
---

Steady the Pilot view (`fpv`) camera and let applications read and recentre the pilot's head.

**Added**

- `CameraController` has optional `recenter()` and `look()` methods, which the `fpv` controller implements.
- The `CameraView` type describes where Pilot view points.
- `CameraPose.clampTargetToGround`: set it to `false` when the look-at target is only a direction and may sit below the terrain.
- `SceneCamera.verticalFovDeg`.
- `PILOT_EYES`, `PILOT_LOOK_AHEAD_M`, and `PILOT_PITCH_DEFAULT_DEG`.

**Changed (breaking)**

- The `fpv` pose rolls with 28% of the wing's bank and 45% of its pitch, and eases into turns, where it used to follow the wing exactly. The eyes still move rigidly with the harness. If you drew an attitude display from `pose.roll`, use `bankDeg` for the wing's own bank.
- The eyes sit at `[-0.4, 0, 0.86]` in the glider's body frame. The default vertical field of view is 78° (was 90°), with a range of 40° to 98°, and the head can pitch up to 160° (`PILOT_PITCH_MAX_DEG`, was 130°) to see the wing.
