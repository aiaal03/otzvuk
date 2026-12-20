"use strict";

globalThis.createView = (canvas, video) => {
  const gl = canvas.getContext("webgl2", {alpha: false, antialias: false, depth: false});
  if (!gl) throw new Error("Для волн нужен WebGL 2. Попробуй открыть страницу в Safari.");
  const vertex = `#version 300 es
    out vec2 uv;
    void main() {
      uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(uv * 2. - 1., 0., 1.);
    }`;
  const fragment = `#version 300 es
    precision highp float;
    in vec2 uv;
    uniform sampler2D picture;
    uniform vec2 size;
    uniform vec2 crop;
    uniform mat3 basis;
    uniform vec3 launch;
    uniform vec2 echoes[10];
    uniform float age;
    uniform float outgoing;
    uniform float halfFov;
    uniform bool panorama;
    uniform bool colour;
    uniform bool quiet;
    uniform bool preview;
    out vec4 pixel;
    const float pi = 3.14159265;

    float value(vec3 color) {
      return dot(color, vec3(.26,.63,.11));
    }
    float sampleAt(vec2 p) {
      return value(textureLod(picture, p, .3).rgb);
    }
    float ridge(float x, float width) {
      float u = x / width;
      return 1. / (1. + u * u);
    }

    void main() {
      vec2 cameraRay = (2. * uv - 1.) * vec2(size.x / size.y, 1.) * halfFov;
      vec3 ray = normalize(basis * vec3(cameraRay, 1.));
      vec2 p = panorama
        ? vec2(.5 + atan(ray.x, ray.y) / (2. * pi), .5 - asin(clamp(ray.z, -1., 1.)) / pi)
        : vec2(.5) + (uv - .5) * crop * vec2(1., -1.);

      vec2 texel = 1. / vec2(textureSize(picture, 0));
      vec2 ex = vec2(texel.x, 0.);
      vec2 ey = vec2(0., texel.y);
      vec3 color = textureLod(picture, p, 0.).rgb;
      float center = value(color);
      float tl = sampleAt(p - ex - ey), t = sampleAt(p - ey), tr = sampleAt(p + ex - ey);
      float l = sampleAt(p - ex), r = sampleAt(p + ex);
      float bl = sampleAt(p - ex + ey), b = sampleAt(p + ey), br = sampleAt(p + ex + ey);
      vec2 sobel = vec2(tr + br - tl - bl + 2. * (r - l), bl + br - tl - tr + 2. * (b - t));
      float local = value(textureLod(picture, p, 1.7).rgb);
      float broad = value(textureLod(picture, p, 3.6).rgb);
      float wash = value(textureLod(picture, p, 5.4).rgb);
      float edge = smoothstep(.035, .50, length(sobel) / (1.18 + 2. * local));
      float halo = min(.75, 2. * abs(broad - local));
      float ink = pow(edge, .66) + .27 * halo + .085 * center;

      float relief = .17 * (local - .5) + .12 * (broad - wash) + .035 * (center - local);
      float path = max(0., .55 * acos(clamp(dot(ray, launch), -.99999, .99999)) + relief);
      float ribbon = 0., after = 0.;
      for (int i = 0; i < 10; ++i) {
        if (echoes[i].y <= 0.) break;
        float since = age - path - .155 * echoes[i].x;
        float strength = sqrt(echoes[i].y);
        float fronts = 1.55 * ridge(since, .004) + .30 * ridge(since, .032)
                       + .35 * ridge(since - .020, .003);
        ribbon = max(ribbon, strength * fronts);
        after = max(after, strength * smoothstep(-.08, .02, since)
                    * exp(-.94 * max(0.,since)));
      }
      float lead = outgoing - .66 * path;
      ribbon += .95 * ridge(lead, .004) + .13 * ridge(lead, .035);
      float base = preview ? .43 : .22;
      float shimmer = .5 + .5 * sin(370. * (broad - .6 * local));
      float surface = .17 + .31 * local + .57 * halo + .68 * edge;
      if (quiet) { ribbon *= .36; after *= .5; base += .18; }
      float intensity = (base + 1.16 * after) * ink
                      + ribbon * (surface + .25 * edge * shimmer);
      float vignette = 1. - .65 * dot(uv - .5, uv - .5);
      vec3 outColor = vec3(clamp(intensity * vignette, 0., 1.));
      if (colour) {
        float white = clamp(1.8 * ribbon * surface + after * edge * .57, 0., 1.);
        outColor = mix(color * .87, vec3(1.), white);
      }
      pixel = vec4(outColor, 1.);
    }`;

  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(shader));
      throw new Error("Не удалось запустить отрисовку. Попробуй обновить Safari.");
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Графика недоступна. Перезапусти Safari.");
  gl.useProgram(program);
  const loc = {};
  for (const name of ["size","crop","basis","launch","echoes","age","outgoing","halfFov","panorama","colour","quiet","preview"]) {
    loc[name] = gl.getUniformLocation(program, name);
  }

  function texture(horizontal) {
    const image = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, horizontal);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    return image;
  }

  const panorama = texture(gl.REPEAT);
  let camera = null;
  let frameTime = -1;
  const illustration = new Image();
  illustration.src = "room.jpg";
  const ready = illustration.decode().then(() => {
    gl.bindTexture(gl.TEXTURE_2D, panorama);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, illustration);
    gl.generateMipmap(gl.TEXTURE_2D);
  });
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const echoes = new Float32Array(20);

  function reset() {
    if (camera) gl.deleteTexture(camera);
    camera = null;
    frameTime = -1;
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function draw(pose, wave, live, colour, preview, now) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(devicePixelRatio, Math.sqrt(1150000 / (w * h)));
    const width = Math.floor(w * scale);
    const height = Math.floor(h * scale);
    if (width !== canvas.width || height !== canvas.height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
      gl.uniform2f(loc.size, width, height);
    }
    let halfFov = Math.min(1.15, Math.max(.62, .545 * h / w));
    if (live) {
      if (video.readyState < 2 || !video.videoWidth) {
        gl.clear(gl.COLOR_BUFFER_BIT);
        return;
      }
      if (!camera) camera = texture(gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, camera);
      if (frameTime !== video.currentTime) {
        frameTime = video.currentTime;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      const aspect = video.videoWidth / video.videoHeight;
      const cropRatio = w / (h * aspect);
      const y = Math.min(1, 1 / cropRatio);
      gl.uniform2f(loc.crop, Math.min(1,cropRatio), y);
      halfFov = .70 * Math.min(1, 1 / aspect) * y;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, panorama);
    }
    gl.uniform1f(loc.halfFov, halfFov);
    gl.uniform1i(loc.panorama, !live);
    gl.uniform1i(loc.preview, preview);
    gl.uniform1i(loc.colour, colour);
    gl.uniform1i(loc.quiet, reducedMotion.matches);
    gl.uniformMatrix3fv(loc.basis, false, [...pose.right, ...pose.up, ...pose.forward]);
    gl.uniform3fv(loc.launch, wave.launch);
    gl.uniform1f(loc.age, (now - wave.echo) / 1000);
    gl.uniform1f(loc.outgoing, (now - wave.sent) / 1000);
    echoes.fill(0);
    wave.peaks.forEach(({distance, strength}, i) => {
      echoes[2 * i] = distance;
      echoes[2 * i + 1] = strength;
    });
    gl.uniform2fv(loc.echoes, echoes);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return halfFov;
  }

  return {ready, draw, reset};
};
