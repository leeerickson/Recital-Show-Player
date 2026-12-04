# Room EQ core (WebAssembly)

The Show Player's Room EQ uses the StreamingIdiot Room EQ plugin's own measurement and correction code, so a room measured in the app and in the plugin gives the same result.

- `vendor/DspCommon.hpp`, `vendor/RoomSweep.hpp`, `vendor/RoomFit.hpp`: copied unchanged from [SI-VST-Plugins](https://github.com/leeerickson/SI-VST-Plugins) `common/` (Room EQ 2.0, commit a1933d1). Both projects are GPL-3.0.
- `roomeq.cpp`: a small C interface around them (the sweep signal, the analysis of a recording, the fit, and the correction's curve).
- `build.sh`: compiles it with clang to WebAssembly and writes `app/js/roomeq-wasm.js` (the module as base64, about 140 KB), which `app/js/roomeq-worker.js` loads. The built file is committed, so building the app needs no C++ tools.

To update from a newer plugin: copy the three headers from the plugin's `common/` into `vendor/`, run `./build.sh`, and run the app's tests (`test/show-test.js`).

The app plays the sweeps and runs the correction filters itself (Web Audio peaking filters, which use the same formulas as the plugin's), in `app/js/engine.js` (`roomMeasure`, `roomApply`).
