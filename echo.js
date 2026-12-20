globalThis.EchoDSP = (() => {
  "use strict";

  const pulseTimes = [0, 0.151, 0.328, 0.487, 0.660];
  const soundSpeed = 343;
  const near = 0.5;
  const far = 6;

  function chirp(sampleRate) {
    if (!Number.isFinite(sampleRate) || sampleRate < 16000 || sampleRate > 192000) {
      throw new Error("Нужен микрофон с частотой записи от 16 до 192 кГц. Отключи гарнитуру.");
    }
    const signal = new Float32Array(Math.round(0.036 * sampleRate));
    for (let i = 0; i < signal.length; i++) {
      const fraction = i / (signal.length - 1);
      const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * fraction);
      const phase = 2 * Math.PI * (i / sampleRate) * (2000 + 2500 * fraction);
      signal[i] = 0.15 * window * Math.sin(phase);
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

  function arrivals(envelope, sampleRate) {
    const starts = pulseTimes.map(time => Math.round(time * sampleRate));
    const lags = envelope.length - starts[starts.length - 1] - Math.ceil(0.106 * sampleRate);
    const scores = new Float32Array(Math.min(lags, Math.ceil(0.6 * sampleRate)));
    for (let i = 0; i < scores.length; i++) {
      let largest = 0;
      let total = 0;
      for (const start of starts) {
        const level = envelope[start + i];
        largest = Math.max(level, largest);
        total += level;
      }
      scores[i] = total - largest;
    }
    const strongest = maximumIndex(scores, 0, scores.length - 1);
    let anchor = strongest;
    const first = Math.max(0, strongest - Math.ceil(2 * far * sampleRate / soundSpeed));
    for (let i = first; i < strongest - 0.001 * sampleRate; i++) {
      if (scores[i] >= 0.3 * scores[strongest] &&
          (i === 0 || scores[i] > scores[i - 1]) && scores[i] >= scores[i + 1]) {
        anchor = i;
        break;
      }
    }
    const slack = Math.round(0.0004 * sampleRate);
    const hits = starts.map(start => {
      const center = start + anchor;
      const index = maximumIndex(envelope, Math.max(0, center - slack), center + slack);
      const tail = [];
      for (let delay = 70; delay <= 105; delay += 0.5) {
        tail.push(envelope[index + Math.round(delay * sampleRate / 1000)]);
      }
      return { index, level: envelope[index], noise: median(tail) };
    });
    const minimum = Math.max(0.0001, 0.12 * median(hits.map(hit => hit.level)));
    const valid = hits.filter(hit => hit.level >= minimum && hit.level >= 9 * hit.noise);
    if (valid.length < 4) {
      throw new Error("Сигнал слабый или прерывистый. Отключи наушники и повтори замер, не закрывая динамик и микрофон.");
    }
    return valid;
  }

  function findPeaks(traces, response, step, threshold) {
    const candidates = [];
    const radius = Math.round(0.085 / step);
    const slack = Math.round(0.035 / step);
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
        return curve[j] > 2 * noise && curve[j] >= 0.45 * value &&
          curve[j] >= curve[j - 1] && curve[j] >= curve[j + 1];
      });
      if (repeats.length < traces.length - 1) continue;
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
      throw new Error("Запись прервалась. Оставь приложение открытым и повтори замер.");
    }
    let clipped = 0;
    for (const sample of samples) {
      if (Math.abs(sample) >= 0.995 && ++clipped >= 3) {
        throw new Error("Перегрузка микрофона. Убавь громкость и повтори замер.");
      }
    }
    const envelope = matchedEnvelope(samples, pulse);
    const hits = arrivals(envelope, sampleRate);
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
    const profile = Array(121).fill(0);
    const scale = Math.max(maximum, 3 * threshold);
    for (let i = Math.round(near / step); i <= Math.round(far / step); i++) {
      const bin = Math.round(i * step / 0.05);
      profile[bin] = Math.max(profile[bin], response[i] / scale);
    }
    return { peaks, profile, pulses: hits.length };
  }

  function simulate(sampleRate, distances) {
    if (!Array.isArray(distances) || distances.length > 24 ||
        !distances.every(d => Number.isFinite(d) && d >= 0 && d <= 15)) {
      throw new Error("Проверь расстояния в модели комнаты.");
    }
    const signal = probe(sampleRate);
    const start = Math.round(0.13 * sampleRate);
    const samples = new Float32Array(start + signal.length + Math.round(0.25 * sampleRate));
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() - 0.5) * 0.0003;
    for (let i = 0; i < signal.length; i++) samples[start + i] += 0.5 * signal[i];
    for (const distance of distances) {
      const shift = start + Math.round(2 * distance * sampleRate / soundSpeed);
      const gain = 0.035 / Math.sqrt(Math.max(near, distance));
      for (let i = 0; i < signal.length; i++) samples[shift + i] += gain * signal[i];
    }
    return samples;
  }

  return Object.freeze({ probe, analyze, simulate });
})();
