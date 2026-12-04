// Room EQ for the Recital Show Player: the StreamingIdiot Room EQ plugin's own measurement and
// correction code (vendor/RoomSweep.hpp, vendor/RoomFit.hpp, unchanged), compiled to WebAssembly.
// JavaScript plays the sweeps and runs the correction filters; this does the analysis and the fit.
//
// Every call works on one shared float buffer (rq_buf), so JavaScript only has to copy arrays in and out.
// The layouts are below and are mirrored in app/js/roomeq-worker.js.
#include "vendor/RoomFit.hpp"
#include <cstdlib>

using namespace afx;
namespace rf = afx::roomfit;
static constexpr int G = sweep::kGridN;   // 240 points, 1/24 octave, 20 Hz .. 19.9 kHz

// Plain allocation (the WebAssembly C++ library is built without exceptions): out of memory stops the module.
void* operator new(size_t n) { void* p = std::malloc(n ? n : 1); if (!p) std::abort(); return p; }
void* operator new[](size_t n) { return operator new(n); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, size_t) noexcept { std::free(p); }
void operator delete[](void* p, size_t) noexcept { std::free(p); }

static sweep::Spec gSpec;
static float* gBuf = nullptr;
static size_t gBufLen = 0;

extern "C" {

// The shared buffer, at least n floats (grown if smaller, keeping what's in it). Its address can change on every call.
__attribute__((export_name("rq_buf"))) float* rq_buf(int n)
{
    if ((size_t)n > gBufLen) {
        float* nb = (float*)std::realloc(gBuf, sizeof(float) * (size_t)n);
        if (nb) { gBuf = nb; gBufLen = (size_t)n; }
    }
    return gBuf;
}

__attribute__((export_name("rq_grid_freq"))) double rq_grid_freq(int i) { return sweep::gridFreq(i); }

// The measurement signal: silence (background noise), a sweep on the left, a pause, a sweep on the right, a pause.
// Returns the total length in samples. rq_spec_part: 0 silence, 1 sweep, 2 pause (samples), 3 peak level.
__attribute__((export_name("rq_spec"))) int rq_spec(double fs, double seconds, float levelDb)
{
    gSpec = sweep::makeSpec(fs, seconds, levelDb);
    return (int)gSpec.totalLen();
}
__attribute__((export_name("rq_spec_part"))) double rq_spec_part(int which)
{
    switch (which) { case 0: return gSpec.preLen; case 1: return gSpec.sweepLen; case 2: return gSpec.gapLen; case 3: return gSpec.amp; default: return 0; }
}
// The left speaker's sweep into the buffer (sweepLen samples); the right one is the same, later.
__attribute__((export_name("rq_sweep"))) float* rq_sweep()
{
    float* b = rq_buf((int)gSpec.sweepLen);
    for (uint32_t n = 0; n < gSpec.sweepLen; ++n) b[n] = sweep::sweepSample(gSpec, n);
    return b;
}

// Analyse a recording. In: buffer = [cal (G floats, dB the mic reads too hot), recording (len floats)].
// Out (buffer, from 0): problem, peakDbfs, noiseDbfs, then per speaker (left, right):
//   ok, arrivalMs, polarity, thdPct, snrDb, snrBassDb, db[G]
static constexpr int kChOut = 6 + G;
__attribute__((export_name("rq_analyse"))) int rq_analyse(int len, int haveCal)
{
    std::vector<float> cal(gBuf, gBuf + G), rec(gBuf + G, gBuf + G + len);
    const sweep::Result r = sweep::analyse(gSpec, rec.data(), rec.size(), haveCal ? cal.data() : nullptr);
    float* o = rq_buf(3 + 2 * kChOut);
    o[0] = (float)r.problem; o[1] = r.peakDbfs; o[2] = r.noiseDbfs;
    for (int c = 0; c < 2; ++c) {
        float* q = o + 3 + c * kChOut;
        const sweep::Channel& ch = r.ch[c];
        q[0] = ch.ok ? 1.f : 0.f; q[1] = (float)ch.arrivalMs; q[2] = (float)ch.polarity; q[3] = ch.thdPct; q[4] = ch.snrDb; q[5] = ch.snrBassDb;
        std::memcpy(q + 6, ch.db, sizeof(float) * G);
    }
    return r.problem;
}

// Fit the correction.
// In (buffer): settings[16], custom target[G] (if settings[8] != 0), nSpots spots, nVerify check spots.
//   settings: 0 lowLimit, 1 highLimit, 2 maxBoost, 3 maxCut, 4 target (0 flat, 1 natural, 2 warm), 5 bassShelfDb,
//             6 align, 7 amount (0..1), 8 custom target given
//   spot: db[2][G], arrivalMs[2], polarity[2], thdPct[2], snrDb[2]   (kSpot floats)
// Out (buffer, offsets from rq_layout): the fit, the analysis, the predicted result and the check.
// A custom target is any smooth curve (dB by grid point); it is fitted as Flat against the room less the curve.
static constexpr int kSpot = 2 * G + 8;
enum Out {
    oN = 0,                 // n[2]
    oPk = 2,                // [2][20] x (f, g, q)
    oTrim = oPk + 2 * rf::kMaxFilters * 3,   // trimDb[2]
    oDelay = oTrim + 2,     // delayMs[2]
    oRoom = oDelay + 2,     // [2][G] the room, both speakers on one reference level
    oSpread = oRoom + 2 * G,// [2][G] spot-to-spot spread
    oTarget = oSpread + 2 * G,  // [G]
    oSkip = oTarget + G,    // [2][G] 1 = dip left alone
    oStats = oSkip + 2 * G, // balanceDb, arrivalDiffMs, polarityMismatch, worstThd, worstSnr, refLo, refHi, nSkipped
    oSkipped = oStats + 8,  // [24] x (f, depthDb, ch)
    oPred = oSkipped + 24 * 3,  // [2][G] predicted after correction
    oDev = oPred + 2 * G,   // before L, before R, predicted L, predicted R, check L, check R
    oVerify = oDev + 6,     // [2][G] the check measurement, levelled to the target
    oEnd = oVerify + 2 * G
};
__attribute__((export_name("rq_layout"))) int rq_layout(int which)
{
    static const int v[] = { oN, oPk, oTrim, oDelay, oRoom, oSpread, oTarget, oSkip, oStats, oSkipped, oPred, oDev, oVerify, oEnd, kSpot, G, rf::kMaxFilters, rf::kMaxSpots };
    return which >= 0 && which < (int)(sizeof v / sizeof v[0]) ? v[which] : -1;
}

static rf::Spot readSpot(const float* p, const float* custom)
{
    rf::Spot s;
    for (int c = 0; c < 2; ++c) for (int i = 0; i < G; ++i) s.db[c][i] = p[c * G + i] - (custom ? custom[i] : 0.f);
    const float* m = p + 2 * G;
    s.arrivalMs[0] = m[0]; s.arrivalMs[1] = m[1]; s.polarity[0] = m[2] < 0 ? -1 : 1; s.polarity[1] = m[3] < 0 ? -1 : 1;
    s.thdPct[0] = m[4]; s.thdPct[1] = m[5]; s.snrDb[0] = m[6]; s.snrDb[1] = m[7];
    return s;
}

__attribute__((export_name("rq_fit"))) int rq_fit(int nSpots, int nVerify)
{
    const float* in = gBuf;
    const float* set = in;
    const bool hasCustom = set[8] != 0;
    // the custom curve, levelled like the plugin's targets (0 dB on average across the reference band)
    std::vector<float> custom;
    rf::Settings st;
    st.lowLimit = set[0]; st.highLimit = set[1]; st.maxBoost = set[2]; st.maxCut = set[3];
    st.target = (int)set[4]; st.bassShelfDb = set[5]; st.align = set[6] != 0;
    const double amount = std::max(0.f, std::min(1.f, set[7]));
    const float* p = in + 16;
    if (hasCustom) { custom.assign(p, p + G); p += G; st.target = rf::kTargetFlat; }
    std::vector<rf::Spot> spots, verify;
    nSpots = std::max(0, std::min(nSpots, rf::kMaxSpots));
    nVerify = std::max(0, std::min(nVerify, rf::kMaxSpots));
    for (int s = 0; s < nSpots; ++s, p += kSpot) spots.push_back(readSpot(p, hasCustom ? custom.data() : nullptr));
    for (int s = 0; s < nVerify; ++s, p += kSpot) verify.push_back(readSpot(p, hasCustom ? custom.data() : nullptr));

    rf::Analysis a = rf::analyse(spots, st);
    if (hasCustom && a.valid) {   // the curve's own average across the reference band is taken off, as the analysis does for its targets
        double m = 0; int n = 0;
        for (int i = 0; i < G; ++i) { const double f = sweep::gridFreq(i); if (f >= a.refLo && f <= a.refHi) { m += custom[i]; ++n; } }
        if (n) for (float& v : custom) v -= (float)(m / n);
    }
    const rf::Fit F = rf::fit(a, spots, st);

    float* o = rq_buf(oEnd);
    std::memset(o, 0, sizeof(float) * oEnd);
    if (!a.valid) return 0;
    for (int c = 0; c < 2; ++c) {
        o[oN + c] = (float)F.n[c];
        for (int k = 0; k < F.n[c]; ++k) { float* q = o + oPk + (c * rf::kMaxFilters + k) * 3; q[0] = F.pk[c][k].f; q[1] = F.pk[c][k].g; q[2] = F.pk[c][k].q; }
        o[oTrim + c] = F.trimDb[c]; o[oDelay + c] = F.delayMs[c];
    }
    float pred[2][G], ver[2][G];
    rf::predicted(a, F, pred, amount);
    o[oDev + 0] = rf::deviation(a, a.room[0], 0, st.lowLimit, st.highLimit);
    o[oDev + 1] = rf::deviation(a, a.room[1], 1, st.lowLimit, st.highLimit);
    o[oDev + 2] = rf::deviation(a, pred[0], 0, st.lowLimit, st.highLimit);
    o[oDev + 3] = rf::deviation(a, pred[1], 1, st.lowLimit, st.highLimit);
    if (!verify.empty()) {
        rf::levelVerify(a, rf::averageSpots(verify), ver);
        o[oDev + 4] = rf::deviation(a, ver[0], 0, st.lowLimit, st.highLimit);
        o[oDev + 5] = rf::deviation(a, ver[1], 1, st.lowLimit, st.highLimit);
    }
    // the room's level (before the shared reference) is arbitrary; the before-curves shown are levelled to the target too
    float before[2][G];
    for (int c = 0; c < 2; ++c) std::memcpy(before[c], a.room[c], sizeof(before[c]));
    rf::levelToTarget(a, before);
    const float* cu = hasCustom ? custom.data() : nullptr;
    for (int c = 0; c < 2; ++c)
        for (int i = 0; i < G; ++i) {
            const float add = cu ? cu[i] : 0.f;
            o[oRoom + c * G + i] = before[c][i] + add;
            o[oSpread + c * G + i] = a.spread[c][i];
            o[oSkip + c * G + i] = a.skip[c][i] ? 1.f : 0.f;
            o[oPred + c * G + i] = pred[c][i] + add;
            if (!verify.empty()) o[oVerify + c * G + i] = ver[c][i] + add;
        }
    for (int i = 0; i < G; ++i) o[oTarget + i] = a.target[i] + (cu ? cu[i] : 0.f);
    o[oStats + 0] = a.balanceDb; o[oStats + 1] = a.arrivalDiffMs; o[oStats + 2] = a.polarityMismatch ? 1.f : 0.f;
    o[oStats + 3] = a.worstThd; o[oStats + 4] = a.worstSnr; o[oStats + 5] = (float)a.refLo; o[oStats + 6] = (float)a.refHi;
    const int ns = std::min<int>(24, (int)a.skipped.size());
    o[oStats + 7] = (float)ns;
    for (int k = 0; k < ns; ++k) { o[oSkipped + k * 3] = a.skipped[k].f; o[oSkipped + k * 3 + 1] = a.skipped[k].depthDb; o[oSkipped + k * 3 + 2] = (float)a.skipped[k].ch; }
    return 1;
}

// The correction's response in dB for one speaker at n frequencies (buffer: fit as rq_fit wrote it, then the
// frequencies from offset oEnd; out: n values from offset oEnd + n). Uses the plugin's own filter maths.
__attribute__((export_name("rq_curve"))) void rq_curve(int ch, int n, float amount, float fs)
{
    float* b = rq_buf(oEnd + 2 * n);
    for (int i = 0; i < n; ++i) {
        const double f = b[oEnd + i];
        double v = b[oTrim + ch] * amount;
        for (int k = 0; k < (int)b[oN + ch]; ++k) {
            const float* q = b + oPk + (ch * rf::kMaxFilters + k) * 3;
            rf::Peq p; p.f = q[0]; p.g = q[1] * amount; p.q = q[2];
            v += rf::peqDb(p, f, fs);
        }
        b[oEnd + n + i] = (float)v;
    }
}

}  // extern "C"
