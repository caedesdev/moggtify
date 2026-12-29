/*!
 * Moggtify – how loud is it?
 * The loudness of a piece of music on the whole, measured the way Spotify and
 * radio stations do it (ITU-R BS.1770, EBU R 128): what the ear hears less of
 * counts less, and quiet parts don't count at all. Listen together plays your
 * own files as loud as Spotify's songs with it.
 *
 *   await Moggtify.loudness(audioBuffer)   → in LUFS, like -14; NaN for silence
 */
(function () {
  "use strict";
  const M = window.Moggtify;
  if (!M || M.loudness) return;

  // The two filters of BS.1770 as b0 b1 b2 a1 a2: a shelf that lifts the highs
  // (`gain`), and one that takes out the lowest lows (no gain).
  function filter(rate, freq, q, gain) {
    const k = Math.tan((Math.PI * freq) / rate), n = 1 + k / q + k * k, mid = Math.pow(gain, 0.4996667741545416) * k / q;
    const b = gain ? [(gain + mid + k * k) / n, (2 * (k * k - gain)) / n, (gain - mid + k * k) / n] : [1, -2, 1];
    return [...b, (2 * (k * k - 1)) / n, (1 - k / q + k * k) / n];
  }

  const lufs = (power) => 10 * Math.log10(power) - 0.691;
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

  M.loudness = async function (pcm) {
    const rate = pcm.sampleRate, step = Math.round(rate / 10), steps = Math.floor(pcm.length / step);
    const sides = Array.from({ length: Math.min(2, pcm.numberOfChannels) }, (_, i) => pcm.getChannelData(i));
    const [s0, s1, s2, s3, s4] = filter(rate, 1681.974450955533, 0.7071752369554196, Math.pow(10, 3.999843853973347 / 20));
    const [, , , p3, p4] = filter(rate, 38.13547087602444, 0.5003270373238773, 0);
    const power = new Float64Array(steps); // of every tenth of a second
    let since = Date.now();
    for (const data of sides) {
      let a = 0, b = 0, c = 0, d = 0;
      for (let i = 0; i < steps; i++) {
        let sum = 0;
        for (let j = i * step, end = j + step; j < end; j++) {
          const x = data[j], y = s0 * x + a, z = y + c;
          a = s1 * x - s3 * y + b;
          b = s2 * x - s4 * y;
          c = -2 * y - p3 * z + d;
          d = y - p4 * z;
          sum += z * z;
        }
        power[i] += (sum / step) * (sides.length === 1 ? 2 : 1); // one channel plays on both sides
        // In small steps, so nothing else has to wait. (A page nobody sees may only go on once a second.)
        if (Date.now() - since >= 4 && !document.hidden) { await M.sleep(1); since = Date.now(); }
      }
    }
    const blocks = []; // of 0.4 seconds, one every tenth
    for (let i = 3; i < steps; i++) blocks.push((power[i] + power[i - 1] + power[i - 2] + power[i - 3]) / 4);
    const heard = blocks.filter((p) => lufs(p) > -70), gate = lufs(mean(heard)) - 10;
    return lufs(mean(heard.filter((p) => lufs(p) > gate)));
  };
})();
