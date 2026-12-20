globalThis.EchoDSP = (() => {
  "use strict";

  const pulseTimes = [0, 0.151, 0.328, 0.487, 0.660];
  const duration = 0.036;
  const amplitude = 0.15;
  const soundSpeed = 343;
  const near = 0.5;
  const far = 6;

  function chirp(sampleRate) {
    if (!Number.isFinite(sampleRate) || sampleRate < 16000 || sampleRate > 192000) {
      throw new Error("Нужен микрофон с частотой записи от 16 до 192 кГц. Отключи гарнитуру.");
    }
    const signal = new Float32Array(Math.round(duration * sampleRate));
    for (let i = 0; i < signal.length; i++) {
      const fraction = i / (signal.length - 1);
      const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * fraction);
      const phase = 2 * Math.PI * (i / sampleRate) * (200 + 3600 * fraction);
      signal[i] = amplitude * window * Math.sin(phase);
    }
    return signal;
  }

  function probe(sampleRate) {
    const pulse = chirp(sampleRate);
    const starts = pulseTimes.map(time => Math.round(time * sampleRate));
    const sequence = new Float32Array(starts[starts.length - 1] + pulse.length);
    for (const start of starts) sequence.set(pulse, start);
    return sequence;
  }

  function fft(real, imag, inverse) {
    const size = real.length;
    for (let i = 1, j = 0; i < size; i++) {
      let bit = size >> 1;
      while (j & bit) {
        j ^= bit;
        bit >>= 1;
      }
      j ^= bit;
      if (i < j) {
        [real[i], real[j]] = [real[j], real[i]];
        [imag[i], imag[j]] = [imag[j], imag[i]];
      }
    }
    for (let span = 2; span <= size; span *= 2) {
      const angle = (inverse ? 2 : -2) * Math.PI / span;
      const stepReal = Math.cos(angle);
      const stepImag = Math.sin(angle);
      for (let start = 0; start < size; start += span) {
        let phaseReal = 1;
        let phaseImag = 0;
        for (let i = start; i < start + span / 2; i++) {
          const j = i + span / 2;
          const r = phaseReal * real[j] - phaseImag * imag[j];
          const s = phaseReal * imag[j] + phaseImag * real[j];
          real[j] = real[i] - r;
          imag[j] = imag[i] - s;
          real[i] += r;
          imag[i] += s;
          const nextReal = phaseReal * stepReal - phaseImag * stepImag;
          phaseImag = phaseReal * stepImag + phaseImag * stepReal;
          phaseReal = nextReal;
        }
      }
    }
  }

  function matchedEnvelope(samples, pulse) {
    const size = 2 ** Math.ceil(Math.log2(samples.length + pulse.length - 1));
    const real = new Float64Array(size);
    const imag = new Float64Array(size);
    const refReal = new Float64Array(size);
    const refImag = new Float64Array(size);
    real.set(samples);
    refReal.set(pulse);
    fft(real, imag, false);
    fft(refReal, refImag, false);
    real[0] = imag[0] = 0;
    real.fill(0, size / 2);
    imag.fill(0, size / 2);
    for (let i = 1; i < size / 2; i++) {
      const r = real[i] * refReal[i] + imag[i] * refImag[i];
      imag[i] = imag[i] * refReal[i] - real[i] * refImag[i];
      real[i] = r;
    }
    fft(real, imag, true);
    const energy = pulse.reduce((sum, value) => sum + value * value, 0);
    const scale = 2 / (size * energy);
    const envelope = new Float32Array(samples.length - pulse.length + 1);
    for (let i = 0; i < envelope.length; i++) {
      envelope[i] = scale * Math.sqrt(real[i] ** 2 + imag[i] ** 2);
    }
    return envelope;
  }

  function median(values) {
    values.sort((a, b) => a - b);
    const middle = values.length >> 1;
    return (values[middle] + values[(values.length - 1) >> 1]) / 2;
  }

  function maximumIndex(values, first, last) {
    let best = first;
    for (let i = first + 1; i <= last; i++) {
      if (values[i] > values[best]) best = i;
    }
    return best;
  }

  function pulseCandidates(envelope, sampleRate) {
    const candidates = [];
    const block = Math.round(0.02 * sampleRate);
    const end = envelope.length - Math.ceil(0.095 * sampleRate);
    const region = Math.round(0.012 * sampleRate);
    const spike = Math.round(0.0005 * sampleRate);
    for (let start = 0; start < end; start += block) {
      const index = maximumIndex(envelope, start, Math.min(start + block, end) - 1);
      const level = envelope[index];
      if (level < 0.0001 || (index && level < envelope[index - 1]) || level < envelope[index + 1]) continue;
      const tail = [];
      for (let delay = 65; delay <= 95; delay += 0.5) {
        tail.push(envelope[index + Math.round(delay * sampleRate / 1000)]);
      }
      const noise = median(tail);
      if (level < 9 * noise) continue;
      let power = 0;
      let focused = 0;
      for (let i = Math.max(0, index - region); i <= index + region; i++) {
        const energy = envelope[i] ** 2;
        power += energy;
        if (Math.abs(i - index) <= spike) focused += energy;
      }
      if (focused >= 0.35 * power) candidates.push({index, level, noise});
    }
    const distinct = [];
    candidates.sort((a, b) => b.level - a.level);
    for (const hit of candidates) {
      if (distinct.every(other => Math.abs(hit.index - other.index) > 0.09 * sampleRate)) {
        distinct.push(hit);
      }
    }
    return distinct;
  }

  function arrivals(envelope, sampleRate) {
    const candidates = pulseCandidates(envelope, sampleRate);
    const matches = candidates.flatMap(hit => pulseTimes.map(time => ({
      ...hit, time, latency: hit.index / sampleRate - time - 0.12
    }))).filter(m => m.latency >= -0.021 && m.latency <= 0.37);
    let best = [];
    let bestScore = -Infinity;
    for (const {latency} of matches) {
      const group = matches.filter(m => m.latency >= latency && m.latency <= latency + 0.041);
      const minimum = 0.12 * median(group.map(m => m.level));
      const hits = group.filter(m => m.level >= minimum);
      const delays = hits.map(m => m.latency);
      const spread = Math.max(...delays) - Math.min(...delays);
      const score = hits.length - 2 * spread - Math.abs(median(delays) - 0.03);
      if (score > bestScore) {
        best = hits;
        bestScore = score;
      }
    }
    best.sort((a, b) => a.time - b.time);
    if (best.length < 2) return best;
    const lookback = Math.ceil(2 * far * sampleRate / soundSpeed);
    const earlier = Float32Array.from({length: lookback + 2}, (_, delay) => {
      const levels = best.map(hit => (envelope[hit.index - delay] ?? 0) / hit.level);
      return best.length === 2 ? Math.min(...levels) : median(levels);
    });
    const slack = Math.round(0.0004 * sampleRate);
    for (let i = lookback; i > 0.001 * sampleRate; i--) {
      if (earlier[i] < 0.3 || earlier[i] <= earlier[i + 1] || earlier[i] < earlier[i - 1]) continue;
      return best.map(hit => {
        const center = Math.max(0, hit.index - i);
        const index = maximumIndex(envelope, Math.max(0, center - slack), center + slack);
        return {...hit, index, level: envelope[index]};
      }).filter(hit => hit.level >= 0.0001 && hit.level >= 9 * hit.noise);
    }
    return best;
  }

  function findPeaks(traces, response, step, threshold) {
    const candidates = [];
    const required = Math.max(2, traces.length - 1);
    const minRatio = traces.length === 2 ? 5 : traces.length === 3 ? 3.5 : 2;
    const radius = Math.round(0.085 / step);
    const slack = Math.round((traces.length >= 4 ? 0.05 : 0.035) / step);
    for (let i = Math.round(near / step); i <= Math.round(far / step); i++) {
      const value = response[i];
      const left = response[i - 1];
      const right = response[i + 1];
      if (value < threshold || value <= left || value < right) continue;
      let lowBefore = value;
      let lowAfter = value;
      for (let j = 1; j <= radius; j++) {
        lowBefore = Math.min(lowBefore, response[i - j]);
        lowAfter = Math.min(lowAfter, response[i + j]);
      }
      if (Math.max(lowBefore, lowAfter) > 0.8 * value) continue;
      const repeats = traces.filter(({ curve, noise }) => {
        const j = maximumIndex(curve, i - slack, i + slack);
        return curve[j] > minRatio * noise && curve[j] >= 0.45 * value &&
          curve[j] >= curve[j - 1] && curve[j] >= curve[j + 1];
      });
      if (repeats.length < required) continue;
      const offset = 0.5 * (left - right) / (left - 2 * value + right);
      const distance = Math.max(near, Math.min(far, (i + offset) * step));
      candidates.push({ distance, strength: value });
    }
    candidates.sort((a, b) => b.strength - a.strength);
    const peaks = [];
    for (const candidate of candidates) {
      if (peaks.some(peak => {
        const gap = Math.abs(peak.distance - candidate.distance);
        return gap < 0.095 || (gap < 0.20 && candidate.strength < peak.strength * 0.05);
      })) continue;
      peaks.push(candidate);
      if (peaks.length === 10) break;
    }
    return peaks;
  }

  function analyze(samples, sampleRate) {
    const pulse = chirp(sampleRate);
    if (!(samples instanceof Float32Array) || samples.length < sampleRate * 0.81 ||
        samples.length > sampleRate * 3 || !samples.every(Number.isFinite)) {
      throw new Error("Запись прервалась. Оставь приложение открытым.");
    }
    let clipped = 0;
    let silent = true;
    for (const sample of samples) {
      if (sample !== 0) silent = false;
      if (Math.abs(sample) >= 0.995 && ++clipped >= 3) {
        throw new RangeError("Перегрузка микрофона. Убавь громкость боковой кнопкой телефона.");
      }
    }
    if (silent) throw new Error("Микрофон передаёт тишину. Проверь доступ к нему и начни заново.");
    const envelope = matchedEnvelope(samples, pulse);
    const hits = arrivals(envelope, sampleRate);
    const pulses = hits.length;
    const level = pulses ? amplitude * median(hits.map(hit => hit.level)) : 0;
    const center = pulses ? median(hits.map(hit => hit.time)) + duration / 2 : 0;
    const first = pulses ? hits[0].time : 0;
    const last = pulses ? hits[pulses - 1].time + duration : 0;
    if (pulses < 2) return {peaks: [], pulses, level, center, first, last};
    const step = soundSpeed / (2 * sampleRate);
    const count = Math.ceil((far + 0.12) / step);
    const traces = hits.map(({ index, level, noise }) => ({
      curve: envelope.slice(index, index + count).map(value => value / level),
      noise: noise / level
    }));
    const response = Float32Array.from({ length: count }, (_, i) => median(traces.map(t => t.curve[i])));
    const noise = median(traces.map(t => t.noise));
    const maximum = response[maximumIndex(response, Math.round(near / step), Math.round(far / step))];
    const threshold = Math.max(0.001, 2.8 * noise, 0.012 * maximum);
    const peaks = findPeaks(traces, response, step, threshold);
    const peakScale = peaks.length ? peaks[0].strength : 1;
    for (const peak of peaks) peak.strength /= peakScale;
    peaks.sort((a, b) => a.distance - b.distance);
    return {peaks, pulses, level, center, first, last};
  }

  return Object.freeze({ probe, analyze, pulseTimes: Object.freeze(pulseTimes) });
})();
