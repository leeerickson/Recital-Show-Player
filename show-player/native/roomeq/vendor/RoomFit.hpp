// Room EQ - from sweep measurements to a per-speaker parametric correction.
//
//   1. Average the spots per speaker (power average; the listening position counts double)
//      and note how much each frequency changes from spot to spot.
//   2. Line both speakers up to one reference level (150 Hz - 4 kHz) so a level
//      difference between them is corrected too (within 3 dB).
//   3. Find dips that EQ can't fix: narrow, deep or position-dependent ones are
//      cancellations (a reflection arriving out of step with the direct sound).
//      Boosting them only wastes amplifier power, so they're left alone and reported.
//   4. Fit up to 20 peaking filters per speaker to reach the target: sharp ones where
//      the room dominates (below ~300 Hz), only broad, gentle ones above, where the
//      measurement is windowed and the ear follows the speaker's direct sound.
//   5. Optionally delay the nearer speaker so both arrive at the same time.
#pragma once
#include "RoomSweep.hpp"
#include <string>
#include <vector>
#include <cstring>
#include <cstdlib>

namespace afx {
namespace roomfit {

using sweep::kGridN;
using sweep::gridFreq;
static constexpr int kMaxSpots = 9;
static constexpr int kMaxFilters = 20;
static constexpr double kFitFs = 48000.0;      // filters are designed by frequency/gain/Q; this only sets the preview
static constexpr double kTransitionHz = 300.0; // below: the room, sharp filters allowed; above: broad only

enum Target { kTargetFlat = 0, kTargetNatural = 1, kTargetWarm = 2 };

// One measured spot: both speakers' responses plus what the measurement noticed
struct Spot {
    float db[2][kGridN] = {};
    float arrivalMs[2] = {0, 0};
    int   polarity[2] = {1, 1};
    float thdPct[2] = {0, 0};
    float snrDb[2] = {0, 0};
};

inline Spot spotFrom(const sweep::Result& r)
{
    Spot s;
    for (int c = 0; c < 2; ++c) {
        std::memcpy(s.db[c], r.ch[c].db, sizeof(s.db[c]));
        s.arrivalMs[c] = (float)r.ch[c].arrivalMs; s.polarity[c] = r.ch[c].polarity;
        s.thdPct[c] = r.ch[c].thdPct; s.snrDb[c] = std::min(r.ch[c].snrDb, r.ch[c].snrBassDb);
    }
    return s;
}

struct Peq { float f = 1000, g = 0, q = 1; };

struct Fit {
    int n[2] = {0, 0};
    Peq pk[2][kMaxFilters];
    float trimDb[2] = {0, 0};     // level balance
    float delayMs[2] = {0, 0};    // added to the nearer speaker
    bool empty() const { return n[0] == 0 && n[1] == 0 && trimDb[0] == 0 && trimDb[1] == 0 && delayMs[0] == 0 && delayMs[1] == 0; }
};

struct Settings {
    double lowLimit = 40, highLimit = 16000;
    float maxBoost = 6, maxCut = 12;
    int target = kTargetFlat;
    float bassShelfDb = 0;        // extra bass on top of the target
    bool align = true;
};

// ---------------------------------------------------------------- target
// Natural: a little extra bass and a gentle treble slope, close to what listeners prefer
// for speakers measured at the seat. Warm: more of both. Plus an optional bass shelf.
inline double targetDb(int target, double f, double shelfDb = 0)
{
    double v = 0;
    if (target == kTargetNatural || target == kTargetWarm) {
        const double bassDb = target == kTargetWarm ? 4.0 : 2.0, bassF = 120;
        const double tiltDb = target == kTargetWarm ? 1.3 : 0.8, tiltF = target == kTargetWarm ? 800 : 1000;
        const double r = f / bassF;
        v += bassDb / (1.0 + r * r);
        if (f > tiltF) v -= tiltDb * std::log2(f / tiltF);
    }
    if (shelfDb != 0) { const double r = f / 90.0; v += shelfDb / (1.0 + r * r * r * r); }
    return v;
}

// ---------------------------------------------------------------- helpers
inline double peqDb(const Peq& p, double f, double fs = kFitFs)
{
    if (std::fabs(p.g) < 1e-3f) return 0.0;
    Biquad b; b.peaking(fs, p.f, p.q, p.g);
    return 20.0 * std::log10(b.magnitudeAt(fs, f));
}

// total correction (dB) for one speaker at f, with Strength applied (0..1)
inline double fitDb(const Fit& F, int ch, double f, double amount = 1.0)
{
    double v = F.trimDb[ch] * amount;
    for (int k = 0; k < F.n[ch]; ++k) { Peq p = F.pk[ch][k]; p.g = (float)(p.g * amount); v += peqDb(p, f); }
    return v;
}

// smoothing width in octaves: none in the bass (the grid is 1/24), 1/3 octave from 1 kHz up,
// where what's left is position-dependent ripple the ear hears as tonal balance, not as peaks
inline double smoothWidth(double f)
{
    if (f <= 200) return 1.0 / 24;
    if (f >= 1000) return 1.0 / 3;
    const double t = std::log(f / 200) / std::log(5.0);
    return std::exp(std::log(1.0 / 24) + t * (std::log(1.0 / 3) - std::log(1.0 / 24)));
}

// dB-average over +-width/2 around each point; width(f) in octaves
template <class W> inline void smooth(const float* in, float* out, W width)
{
    for (int i = 0; i < kGridN; ++i) {
        const int half = (int)std::lround(width(gridFreq(i)) * sweep::kGridPerOct * 0.5);
        double s = 0; int n = 0;
        for (int j = std::max(0, i - half); j <= std::min(kGridN - 1, i + half); ++j) { s += in[j]; ++n; }
        out[i] = (float)(s / n);
    }
}
inline void smoothFixed(const float* in, float* out, double oct) { smooth(in, out, [oct](double) { return oct; }); }

inline double meanIn(const float* v, double lo, double hi)
{
    double s = 0; int n = 0;
    for (int i = 0; i < kGridN; ++i) { const double f = gridFreq(i); if (f >= lo && f <= hi) { s += v[i]; ++n; } }
    return n ? s / n : 0.0;
}

// ---------------------------------------------------------------- the analysis
struct Skipped { float f, depthDb; int ch; };

struct Analysis {
    bool valid = false;
    float room[2][kGridN] = {};     // averaged response per speaker, both on one reference level
    float spread[2][kGridN] = {};   // spot-to-spot standard deviation (dB)
    float target[kGridN] = {};
    float need[2][kGridN] = {};     // correction wanted (before the filters), 0 where skipped
    bool  skip[2][kGridN] = {};     // dips left alone
    std::vector<Skipped> skipped;
    float balanceDb = 0;            // left minus right, reference band
    float arrivalDiffMs = 0;        // right minus left, at the listening spot
    bool  polarityMismatch = false;
    float worstThd = 0, worstSnr = 99;
    double refLo = 150, refHi = 4000;
};

inline Analysis analyse(const std::vector<Spot>& spots, const Settings& st)
{
    Analysis a;
    if (spots.empty()) return a;
    a.valid = true;
    const int ns = (int)spots.size();
    a.refLo = std::max(st.lowLimit, 150.0); a.refHi = std::min(st.highLimit, 4000.0);
    if (a.refHi <= a.refLo * 2) { a.refLo = 150; a.refHi = 4000; }

    // weighted power average and spread
    for (int c = 0; c < 2; ++c)
        for (int i = 0; i < kGridN; ++i) {
            double p = 0, wsum = 0, m = 0;
            for (int s = 0; s < ns; ++s) {
                const double w = (s == 0 && ns > 1) ? 2.0 : 1.0;
                p += w * std::pow(10.0, spots[s].db[c][i] / 10.0); m += w * spots[s].db[c][i]; wsum += w;
            }
            a.room[c][i] = (float)(10 * std::log10(p / wsum));
            m /= wsum;
            double v = 0;
            for (int s = 0; s < ns; ++s) { const double w = (s == 0 && ns > 1) ? 2.0 : 1.0; v += w * (spots[s].db[c][i] - m) * (spots[s].db[c][i] - m); }
            a.spread[c][i] = ns > 1 ? (float)std::sqrt(v / wsum) : 0.f;
        }

    // one reference level for both speakers
    float sm[2][kGridN];
    for (int c = 0; c < 2; ++c) smooth(a.room[c], sm[c], smoothWidth);
    const double mL = meanIn(sm[0], a.refLo, a.refHi), mR = meanIn(sm[1], a.refLo, a.refHi);
    const double ref = 0.5 * (mL + mR);
    for (int c = 0; c < 2; ++c) for (int i = 0; i < kGridN; ++i) { a.room[c][i] -= (float)ref; sm[c][i] -= (float)ref; }
    a.balanceDb = (float)(mL - mR);

    for (int i = 0; i < kGridN; ++i) a.target[i] = (float)targetDb(st.target, gridFreq(i), st.bassShelfDb);
    const double tm = meanIn(a.target, a.refLo, a.refHi);
    for (int i = 0; i < kGridN; ++i) a.target[i] -= (float)tm;

    // what each speaker needs, after its level trim
    const double trim[2] = { std::max(-3.0, std::min(3.0, -(mL - ref))), std::max(-3.0, std::min(3.0, -(mR - ref))) };
    for (int c = 0; c < 2; ++c) {
        float wide[kGridN];
        smoothFixed(a.room[c], wide, 1.0 / 3);
        for (int i = 0; i < kGridN; ++i) {
            const double f = gridFreq(i);
            double inside = 1.0;   // soft edges at the limits (1/3 octave)
            if (f < st.lowLimit) inside = std::max(0.0, 1.0 - 3.0 * std::log2(st.lowLimit / f));
            if (f > st.highLimit) inside = std::max(0.0, 1.0 - 3.0 * std::log2(f / st.highLimit));
            const double want = a.target[i] - (sm[c][i] + trim[c]);
            // dips that can't be fixed: narrow, deep, or different at every spot
            const double depth = wide[i] - a.room[c][i];
            // notch depth: how far it sits below the highest point on each side (within 1/4 octave)
            double hl = -1e9, hr = -1e9;
            for (int j = std::max(0, i - 6); j < i; ++j) hl = std::max(hl, (double)a.room[c][j]);
            for (int j = i + 1; j <= std::min(kGridN - 1, i + 6); ++j) hr = std::max(hr, (double)a.room[c][j]);
            const double notch = std::min(hl, hr) - a.room[c][i];
            bool cancel = false;
            if (want > 0.5 && f < 1500 && inside > 0) {
                if (depth > 5.0) cancel = true;
                if (notch > 6.0 && want > 1.0 && f > 50) cancel = true;
                if (a.spread[c][i] > 3.5f && depth > 2.0) cancel = true;
                if (want > st.maxBoost + 3.0) cancel = true;
            }
            a.skip[c][i] = cancel;
            a.need[c][i] = (float)(inside * std::max<double>(-st.maxCut, std::min<double>(st.maxBoost, want)));
        }
        // widen each skipped dip to its full extent (as far as boost is wanted, up to 1/2 octave each way)
        {
            bool seed[kGridN];
            std::memcpy(seed, a.skip[c], sizeof(seed));
            const int reach = sweep::kGridPerOct / 2;
            for (int i = 0; i < kGridN; ++i) {
                if (!seed[i]) continue;
                for (int d = -1; d <= 1; d += 2)
                    for (int j = i + d, n = 0; j >= 0 && j < kGridN && n < reach && a.need[c][j] > 0.3f; j += d, ++n)
                        a.skip[c][j] = true;
            }
        }
        for (int i = 0; i < kGridN;) {
            if (!a.skip[c][i]) { ++i; continue; }
            int j = i, lowest = i;
            while (j < kGridN && a.skip[c][j]) { if (a.room[c][j] < a.room[c][lowest]) lowest = j; ++j; }
            const float depth = std::max(wide[lowest] - a.room[c][lowest], a.need[c][lowest]);
            if (depth >= 3.f) a.skipped.push_back({ (float)gridFreq(lowest), depth, c });
            i = j;
        }
    }

    const Spot& main = spots[0];
    a.arrivalDiffMs = main.arrivalMs[1] - main.arrivalMs[0];
    a.polarityMismatch = main.polarity[0] != main.polarity[1];
    for (const Spot& s : spots) for (int c = 0; c < 2; ++c) { a.worstThd = std::max(a.worstThd, s.thdPct[c]); a.worstSnr = std::min(a.worstSnr, s.snrDb[c]); }
    return a;
}

// ---------------------------------------------------------------- the filter fit
namespace detail {

struct Problem {
    float need[kGridN], w[kGridN];
    bool skip[kGridN];
};

inline double qMax(double f) { return f < kTransitionHz ? 12.0 : (f < 1000 ? 4.0 : 2.0); }
inline double boostCap(double f, const Settings& st) { return f < kTransitionHz ? st.maxBoost : std::min<double>(st.maxBoost, 3.0); }
inline double cutCap(double f, const Settings& st)   { return f < kTransitionHz ? st.maxCut : std::min<double>(st.maxCut, f < 1000 ? 8.0 : 6.0); }

// every filter costs a little (boosts twice as much as cuts), so stacked or wasted filters lose
inline double penalty(const Peq& p) { return 1.5 + (p.g > 0 ? 1.0 : 0.5) * std::fabs(p.g); }   // a fixed price per filter + its size
inline double penalty(const std::vector<Peq>& F) { double s = 0; for (const Peq& p : F) s += penalty(p); return s; }

inline double err(const Problem& P, int i, double resp)
{
    if (P.skip[i]) return resp > 0 ? -resp : 0.0;   // never boost into a cancellation; cutting there is fine
    return P.need[i] - resp;
}

inline double cost(const Problem& P, const double* resp)
{
    double J = 0;
    for (int i = 0; i < kGridN; ++i) { const double e = err(P, i, resp[i]); J += P.w[i] * e * e; }
    return J;
}

// fast |H|^2 of a biquad on the grid: cos(w) and cos(2w) are computed once
struct GridTrig { double c1[kGridN], c2[kGridN]; GridTrig() { for (int i = 0; i < kGridN; ++i) { const double w = 2 * M_PI * gridFreq(i) / kFitFs; c1[i] = std::cos(w); c2[i] = std::cos(2 * w); } } };
inline const GridTrig& trig() { static const GridTrig t; return t; }

inline void filterCurve(const Peq& p, double* out)
{
    if (std::fabs(p.g) < 1e-3f) { for (int i = 0; i < kGridN; ++i) out[i] = 0; return; }
    Biquad b; b.peaking(kFitFs, p.f, p.q, p.g);
    const GridTrig& t = trig();
    const double nb0 = b.b0 * b.b0 + b.b1 * b.b1 + b.b2 * b.b2, nb1 = 2 * (b.b0 * b.b1 + b.b1 * b.b2), nb2 = 2 * b.b0 * b.b2;
    const double na0 = 1 + b.a1 * b.a1 + b.a2 * b.a2, na1 = 2 * (b.a1 + b.a1 * b.a2), na2 = 2 * b.a2;
    for (int i = 0; i < kGridN; ++i)
        out[i] = 10.0 * std::log10((nb0 + nb1 * t.c1[i] + nb2 * t.c2[i]) / (na0 + na1 * t.c1[i] + na2 * t.c2[i]));
}

inline void clampPeq(Peq& p, const Settings& st)
{
    p.f = (float)std::max(15.0, std::min(20000.0, (double)p.f));
    p.g = (float)std::max(-cutCap(p.f, st), std::min(boostCap(p.f, st), (double)p.g));
    // narrow boosts ring and only work at one spot: cuts may be sharp (room modes), boosts stay broad
    p.q = (float)std::max(0.4, std::min(p.g > 0 ? std::min(4.0, qMax(p.f)) : qMax(p.f), (double)p.q));
}

// coordinate descent over every filter's frequency, gain and Q
inline void refine(const Problem& P, std::vector<Peq>& F, std::vector<std::vector<double>>& curves, const Settings& st, int passes)
{
    double resp[kGridN] = {};
    for (size_t k = 0; k < F.size(); ++k) for (int i = 0; i < kGridN; ++i) resp[i] += curves[k][i];
    double J = cost(P, resp) + penalty(F);
    double sf = 1.0 / 24, sg = 0.5, sq = 0.15;
    std::vector<double> trial(kGridN);
    for (int pass = 0; pass < passes; ++pass) {
        bool improved = false;
        for (size_t k = 0; k < F.size(); ++k)
            for (int par = 0; par < 3; ++par)
                for (int dir = -1; dir <= 1; dir += 2) {
                    Peq t = F[k];
                    if (par == 0) t.f = (float)(t.f * std::pow(2.0, dir * sf));
                    else if (par == 1) t.g = (float)(t.g + dir * sg);
                    else t.q = (float)(t.q * std::exp(dir * sq));
                    clampPeq(t, st);
                    filterCurve(t, trial.data());
                    double r2[kGridN];
                    for (int i = 0; i < kGridN; ++i) r2[i] = resp[i] - curves[k][i] + trial[i];
                    const double J2 = cost(P, r2) + penalty(F) - penalty(F[k]) + penalty(t);
                    if (J2 < J - 1e-9) {
                        J = J2; F[k] = t; curves[k] = trial; std::memcpy(resp, r2, sizeof(resp)); improved = true;
                        break;
                    }
                }
        if (!improved) {
            sf *= 0.5; sg *= 0.5; sq *= 0.5;
            if (sg < 0.02) break;
        }
    }
}

} // namespace detail

// residual (dB) left after the filters, for one speaker
inline void residual(const Analysis& a, const Fit& F, int c, float* out)
{
    for (int i = 0; i < kGridN; ++i) out[i] = (float)(a.need[c][i] - (fitDb(F, c, gridFreq(i)) - F.trimDb[c]));
}

inline Fit fit(const Analysis& a, const std::vector<Spot>& spots, const Settings& st)
{
    using namespace detail;
    Fit out;
    if (!a.valid) return out;
    const double mid = 0.5 * (meanIn(a.room[0], a.refLo, a.refHi) + meanIn(a.room[1], a.refLo, a.refHi));
    for (int c = 0; c < 2; ++c) {
        out.trimDb[c] = (float)std::max(-3.0, std::min(3.0, -(meanIn(a.room[c], a.refLo, a.refHi) - mid)));
        out.trimDb[c] = std::round(out.trimDb[c] * 10.f) / 10.f;

        Problem P;
        for (int i = 0; i < kGridN; ++i) {
            const double f = gridFreq(i);
            const bool inside = f >= st.lowLimit && f <= st.highLimit;
            P.skip[i] = a.skip[c][i];
            P.need[i] = a.need[c][i];
            double w = inside ? 1.0 : 0.3;                 // outside: hold the response at 0
            if (f > 10000) w *= 0.5;
            if (f > kTransitionHz) w *= 0.8;
            if (P.need[i] > 0 && !P.skip[i]) w *= 0.75;    // prefer cutting peaks to filling dips
            P.w[i] = (float)w;
        }
        std::vector<Peq> F;
        std::vector<std::vector<double>> curves;
        double resp[kGridN] = {};
        double J = cost(P, resp);   // (+ penalty of no filters = 0)
        bool tried[kGridN] = {};   // places where a filter didn't pay off
        for (int it = 0; it < 3 * kMaxFilters && (int)F.size() < kMaxFilters; ++it) {
            // biggest weighted miss that a filter could fix
            int best = -1; double bv = 0;
            for (int i = 0; i < kGridN; ++i) {
                const double e = err(P, i, resp[i]);
                if (tried[i] || (P.skip[i] && e > 0)) continue;
                const double f = gridFreq(i);
                if (f < st.lowLimit / 1.1 || f > st.highLimit * 1.1) continue;
                const double lim = f < kTransitionHz ? 0.6 : 1.0;   // what's close enough
                const double v = std::sqrt(P.w[i]) * std::fabs(e);
                if (std::fabs(e) > lim && v > bv) { bv = v; best = i; }
            }
            if (best < 0) break;
            const double e0 = err(P, best, resp[best]);
            int l = best, r = best;   // width where the miss is over half its height
            while (l > 0 && err(P, l - 1, resp[l - 1]) * e0 > 0.25 * e0 * e0 * 2) --l;
            while (r < kGridN - 1 && err(P, r + 1, resp[r + 1]) * e0 > 0.25 * e0 * e0 * 2) ++r;
            const double bw = std::max(1.0 / 24, (r - l + 1) / (double)sweep::kGridPerOct);
            Peq p; p.f = (float)gridFreq(best); p.g = (float)e0;
            p.q = (float)(1.0 / (2.0 * std::sinh(std::log(2.0) / 2.0 * bw)));
            clampPeq(p, st);
            std::vector<double> cv(kGridN); filterCurve(p, cv.data());
            F.push_back(p); curves.push_back(cv);
            refine(P, F, curves, st, 30);
            for (int i = 0; i < kGridN; ++i) { resp[i] = 0; for (auto& cc : curves) resp[i] += cc[i]; }
            const double J2 = cost(P, resp) + penalty(F);
            if (J2 > J * 0.99) {   // not worth a filter here: undo, and don't try this spot again
                F.pop_back(); curves.pop_back();
                refine(P, F, curves, st, 10);
                for (int i = 0; i < kGridN; ++i) { resp[i] = 0; for (auto& cc : curves) resp[i] += cc[i]; }
                J = cost(P, resp) + penalty(F);
                for (int j = std::max(0, best - 4); j <= std::min(kGridN - 1, best + 4); ++j) tried[j] = true;
                continue;
            }
            J = J2;
        }
        refine(P, F, curves, st, 60);
        // drop filters that ended up doing nothing, sort by frequency, round for display/export
        std::vector<Peq> keep;
        for (Peq p : F) if (std::fabs(p.g) >= 0.2f) {
            p.f = std::round(p.f * 10.f) / 10.f; p.g = std::round(p.g * 10.f) / 10.f; p.q = std::round(p.q * 100.f) / 100.f;
            keep.push_back(p);
        }
        std::sort(keep.begin(), keep.end(), [](const Peq& x, const Peq& y) { return x.f < y.f; });
        out.n[c] = (int)keep.size();
        for (int k = 0; k < out.n[c]; ++k) out.pk[c][k] = keep[k];
    }
    if (st.align && !spots.empty()) {
        const double d = a.arrivalDiffMs;   // > 0: right arrives later, so delay left
        if (std::fabs(d) > 0.02 && std::fabs(d) <= 10.0) out.delayMs[d > 0 ? 0 : 1] = (float)(std::round(std::fabs(d) * 1000.0) / 1000.0);
    }
    return out;
}

// Overall level is arbitrary (Output trim sets it), so curves are judged after one shared gain
// that lines them up with the target across the reference band, skipped dips left out.
inline void levelToTarget(const Analysis& a, float cv[2][kGridN])
{
    double sum = 0; int n = 0;
    for (int c = 0; c < 2; ++c)
        for (int i = 0; i < kGridN; ++i) {
            const double f = gridFreq(i);
            if (f < a.refLo || f > a.refHi || a.skip[c][i]) continue;
            sum += a.target[i] - cv[c][i]; ++n;
        }
    const float off = n ? (float)(sum / n) : 0.f;
    for (int c = 0; c < 2; ++c) for (int i = 0; i < kGridN; ++i) cv[c][i] += off;
}

// predicted response of both speakers after the correction (dB), levelled to the target
inline void predicted(const Analysis& a, const Fit& F, float out[2][kGridN], double amount = 1.0)
{
    for (int c = 0; c < 2; ++c)
        for (int i = 0; i < kGridN; ++i) out[c][i] = (float)(a.room[c][i] + fitDb(F, c, gridFreq(i), amount));
    levelToTarget(a, out);
}

// How close a response is to the target: the largest deviation of the smoothed curve
// (1/6 octave, widening to 1/3 octave in the treble like the correction) inside the limits, ignoring dips EQ can't fix: the ones the fit left alone, and any
// narrow cancellation in this curve itself (more than 5 dB below its 1/3-octave average).
inline float deviation(const Analysis& a, const float* curve, int c, double lo, double hi)
{
    float wide[kGridN];
    smoothFixed(curve, wide, 1.0 / 3);
    bool skip[kGridN];
    for (int i = 0; i < kGridN; ++i) skip[i] = a.skip[c][i] || wide[i] - curve[i] > 5.f;
    for (int pass = 0; pass < 2; ++pass)   // and the slopes into them
        for (int i = 1; i < kGridN - 1; ++i)
            if (!skip[i] && (skip[i - 1] || skip[i + 1]) && wide[i] - curve[i] > 2.f) skip[i] = true;
    float worst = 0;
    for (int i = 0; i < kGridN; ++i) {
        const double f = gridFreq(i);
        if (f < lo || f > hi || skip[i]) continue;
        // 1/6 octave, or the correction's own resolution where that's wider (1/3 octave in the treble)
        const int half = (int)std::lround(std::max(1.0 / 6, smoothWidth(f)) * sweep::kGridPerOct * 0.5);
        double sum = 0; int n = 0;
        for (int j = std::max(0, i - half); j <= std::min(kGridN - 1, i + half); ++j)
            if (!skip[j]) { sum += curve[j] - a.target[j]; ++n; }
        if (n) worst = std::max(worst, (float)std::fabs(sum / n));
    }
    return worst;
}

// Several spots averaged into one (power average, the first spot counting double), as the analysis does
inline Spot averageSpots(const std::vector<Spot>& v)
{
    Spot o;
    if (v.empty()) return o;
    o = v[0];
    const int n = (int)v.size();
    for (int c = 0; c < 2; ++c)
        for (int i = 0; i < kGridN; ++i) {
            double p = 0, ws = 0;
            for (int s = 0; s < n; ++s) { const double w = (s == 0 && n > 1) ? 2.0 : 1.0; p += w * std::pow(10.0, v[s].db[c][i] / 10.0); ws += w; }
            o.db[c][i] = (float)(10 * std::log10(p / ws));
        }
    return o;
}

// A Check-result measurement (or several, averaged), levelled to the target like the prediction
inline void levelVerify(const Analysis& a, const Spot& v, float out[2][kGridN])
{
    for (int c = 0; c < 2; ++c) std::memcpy(out[c], v.db[c], sizeof(out[c]));
    levelToTarget(a, out);
}

// ---------------------------------------------------------------- saved data (locale-independent)
inline std::string num(double v, int dec)
{
    long long sc = 1; for (int i = 0; i < dec; ++i) sc *= 10;
    const long long n = std::llround(std::fabs(v) * sc);
    std::string s = (v < 0 && n) ? "-" : "";
    s += std::to_string(n / sc);
    if (dec) { std::string fr = std::to_string(n % sc); while ((int)fr.size() < dec) fr = "0" + fr; s += "." + fr; }
    return s;
}
inline bool parse(const char*& p, float& out)
{
    bool neg = false; if (*p == '-') { neg = true; ++p; }
    if (*p < '0' || *p > '9') return false;
    double v = 0; while (*p >= '0' && *p <= '9') v = v * 10 + (*p++ - '0');
    if (*p == '.') { ++p; double sc = 0.1; while (*p >= '0' && *p <= '9') { v += (*p++ - '0') * sc; sc *= 0.1; } }
    out = (float)(neg ? -v : v);
    return true;
}
inline bool expect(const char*& p, char c) { if (*p != c) return false; ++p; return true; }

// spots: "2|" then per spot "arrL,arrR,polL,polR,thdL,thdR,snrL,snrR:L0,...,L239,R0,...,R239", joined by '/'
inline std::string encodeSpots(const std::vector<Spot>& spots)
{
    std::string s = "2|";
    for (size_t k = 0; k < spots.size(); ++k) {
        const Spot& sp = spots[k];
        if (k) s += '/';
        s += num(sp.arrivalMs[0], 3) + "," + num(sp.arrivalMs[1], 3) + "," + num(sp.polarity[0], 0) + "," + num(sp.polarity[1], 0) + "," +
             num(sp.thdPct[0], 2) + "," + num(sp.thdPct[1], 2) + "," + num(sp.snrDb[0], 1) + "," + num(sp.snrDb[1], 1) + ":";
        for (int c = 0; c < 2; ++c) for (int i = 0; i < kGridN; ++i) { if (c || i) s += ','; s += num(sp.db[c][i], 1); }
    }
    return s;
}
inline std::vector<Spot> decodeSpots(const char* str)
{
    std::vector<Spot> out;
    if (!str || std::strncmp(str, "2|", 2) != 0) return out;
    const char* p = str + 2;
    while (*p && (int)out.size() < kMaxSpots) {
        Spot sp; float v[8];
        for (int k = 0; k < 8; ++k) { if (!parse(p, v[k])) return out; if (!expect(p, k < 7 ? ',' : ':')) return out; }
        sp.arrivalMs[0] = v[0]; sp.arrivalMs[1] = v[1]; sp.polarity[0] = v[2] < 0 ? -1 : 1; sp.polarity[1] = v[3] < 0 ? -1 : 1;
        sp.thdPct[0] = v[4]; sp.thdPct[1] = v[5]; sp.snrDb[0] = v[6]; sp.snrDb[1] = v[7];
        for (int c = 0; c < 2; ++c) for (int i = 0; i < kGridN; ++i) {
            if ((c || i) && !expect(p, ',')) return out;
            if (!parse(p, sp.db[c][i]) || std::fabs(sp.db[c][i]) > 200.f) return out;
        }
        out.push_back(sp);
        if (*p == '/') ++p; else break;
    }
    return out;
}

// fit: "F1|trimL,trimR,delayL,delayR|f:g:q,f:g:q,...|f:g:q,..."  (left list, right list; either may be empty)
inline std::string encodeFit(const Fit& F)
{
    std::string s = "F1|" + num(F.trimDb[0], 1) + "," + num(F.trimDb[1], 1) + "," + num(F.delayMs[0], 3) + "," + num(F.delayMs[1], 3);
    for (int c = 0; c < 2; ++c) {
        s += '|';
        for (int k = 0; k < F.n[c]; ++k) {
            if (k) s += ',';
            s += num(F.pk[c][k].f, 1) + ":" + num(F.pk[c][k].g, 1) + ":" + num(F.pk[c][k].q, 2);
        }
    }
    return s;
}
inline bool decodeFit(const char* str, Fit& F)
{
    F = Fit();
    if (!str || std::strncmp(str, "F1|", 3) != 0) return false;
    const char* p = str + 3;
    float v[4];
    for (int k = 0; k < 4; ++k) { if (!parse(p, v[k])) return false; if (k < 3 && !expect(p, ',')) return false; }
    F.trimDb[0] = std::max(-6.f, std::min(6.f, v[0])); F.trimDb[1] = std::max(-6.f, std::min(6.f, v[1]));
    F.delayMs[0] = std::max(0.f, std::min(20.f, v[2])); F.delayMs[1] = std::max(0.f, std::min(20.f, v[3]));
    for (int c = 0; c < 2; ++c) {
        if (!expect(p, '|')) return c == 1;   // a missing right list is allowed
        while (*p && *p != '|' && F.n[c] < kMaxFilters) {
            Peq q;
            if (!parse(p, q.f) || !expect(p, ':') || !parse(p, q.g) || !expect(p, ':') || !parse(p, q.q)) return false;
            if (q.f < 10 || q.f > 24000 || q.q < 0.1f || q.q > 40 || std::fabs(q.g) > 30) return false;
            F.pk[c][F.n[c]++] = q;
            if (*p == ',') ++p;
        }
    }
    return true;
}

} // namespace roomfit
} // namespace afx
