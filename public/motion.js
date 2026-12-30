// 🎮 Controllers 2.0, guest side: 📳 phone motion and 👆 touch on the game picture -> the Pad's extras
// (public/input.js ids 26..34, sent as input frame v2). The host hands them to its loopback DSU server, which
// Cemu / Dolphin / Ryujinx / Azahar read as a motion + touch source (see core/streaming/dsu.mjs).
//
// Motion is OFF until the player taps 📳 (browsers need a tap, iPhones ask for permission), and only shows for
// consoles that use it. Touch on the picture only for consoles with a touch screen. Nothing here leaves the page
// except as those numbers.
(function () {
  "use strict";
  const MOTION_SYSTEMS = new Set(["wii", "wiiu", "switch", "n3ds", "nds"]);
  const TOUCH_SYSTEMS = new Set(["nds", "n3ds", "wiiu", "switch"]);
  const G = 9.80665, ACC = 4096, GYRO = 16;     // frame units: g x 4096, deg/s x 16

  // video: the guest's <video>; button: the 📳 HUD button (hidden unless this console uses motion).
  function attach(pad, { video, button, system }) {
    const I = window.RH.Input, X = I.X;
    let motionOn = false, sys = system;
    const clamp = v => Math.max(-32767, Math.min(32767, Math.round(v)));

    // ---- 📳 motion
    const onMotion = e => {
      const r = e.rotationRate || {}, a = e.accelerationIncludingGravity || {};
      // Phone axes: beta = tilt forward/back (pitch), alpha = turn flat (yaw), gamma = tilt sideways (roll).
      pad.set("motion", X.GYRO, clamp((r.beta || 0) * GYRO));
      pad.set("motion", X.GYRO + 1, clamp((r.alpha || 0) * GYRO));
      pad.set("motion", X.GYRO + 2, clamp((r.gamma || 0) * GYRO));
      pad.set("motion", X.ACCEL, clamp((a.x || 0) / G * ACC));
      pad.set("motion", X.ACCEL + 1, clamp((a.y || 0) / G * ACC));
      pad.set("motion", X.ACCEL + 2, clamp((a.z || 0) / G * ACC));
    };
    const stopMotion = () => { window.removeEventListener("devicemotion", onMotion); pad.clear("motion"); motionOn = false; paint(); };
    async function startMotion() {
      try {
        // iPhone / iPad: needs a tap and the player's OK.
        if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") {
          if (await DeviceMotionEvent.requestPermission() !== "granted") throw new Error("denied");
        }
      } catch { button.title = "Motion wasn't allowed on this device."; return; }
      window.addEventListener("devicemotion", onMotion);
      motionOn = true; paint();
    }
    const canMotion = () => MOTION_SYSTEMS.has(sys) && typeof DeviceMotionEvent !== "undefined" && window.isSecureContext !== false && matchMedia("(pointer: coarse)").matches;
    function paint() {
      if (!button) return;
      button.hidden = !canMotion();
      button.textContent = motionOn ? "📳 Motion on" : "📳 Motion";
      button.classList.toggle("on", motionOn);
      button.title = motionOn ? "Your phone's tilt and turns go to the game (Wii / Switch / 3DS). Tap to stop." : "Send your phone's tilt and turns to the game, like a Wii Remote or Joy-Con";
    }
    if (button) button.onclick = () => (motionOn ? stopMotion() : startMotion());

    // ---- 👆 touch on the picture (the visible video area, letterboxing excluded)
    let touchId = null;
    function where(e) {
      const r = video.getBoundingClientRect(), vw = video.videoWidth || r.width, vh = video.videoHeight || r.height;
      const k = Math.min(r.width / vw, r.height / vh), w = vw * k, h = vh * k;
      const x = (e.clientX - r.left - (r.width - w) / 2) / w, y = (e.clientY - r.top - (r.height - h) / 2) / h;
      return x < 0 || y < 0 || x > 1 || y > 1 ? null : [Math.round(x * 32767), Math.round(y * 32767)];
    }
    const touchUp = e => { if (e.pointerId !== touchId) return; touchId = null; pad.set("ptr", X.TDOWN, 0); };
    const touchDown = e => {
      if (!TOUCH_SYSTEMS.has(sys) || touchId != null) return;
      const p = where(e); if (!p) return;
      touchId = e.pointerId;
      if (e.pointerType === "touch") e.preventDefault();
      pad.set("ptr", X.TX, p[0]); pad.set("ptr", X.TY, p[1]); pad.set("ptr", X.TDOWN, 1);
    };
    const touchMove = e => {
      if (e.pointerId !== touchId) return;
      const p = where(e); if (!p) return touchUp(e);
      pad.set("ptr", X.TX, p[0]); pad.set("ptr", X.TY, p[1]);
    };
    video.addEventListener("pointerdown", touchDown);
    window.addEventListener("pointermove", touchMove);
    window.addEventListener("pointerup", touchUp);
    window.addEventListener("pointercancel", touchUp);
    video.style.touchAction = "none";
    paint();

    return {
      system(s) { sys = s; if (!MOTION_SYSTEMS.has(s) && motionOn) stopMotion(); if (!TOUCH_SYSTEMS.has(s)) pad.clear("ptr"); paint(); },
      destroy() {
        stopMotion(); pad.clear("ptr");
        video.removeEventListener("pointerdown", touchDown);
        window.removeEventListener("pointermove", touchMove);
        window.removeEventListener("pointerup", touchUp);
        window.removeEventListener("pointercancel", touchUp);
      },
    };
  }

  window.RH = Object.assign(window.RH || {}, { Motion: { attach, MOTION_SYSTEMS, TOUCH_SYSTEMS } });
})();
