// Opening intro: plays static/eagle.mp4 (claw slashes, flash, then the logo and title — same as the
// phone app), then the app opens. If the video is missing, the logo and title fade in instead.
// Shown once per browser session.
(function () {
  let seen = false;
  try { seen = sessionStorage.getItem("splash") === "1"; sessionStorage.setItem("splash", "1"); } catch (e) {}
  if (seen) return;

  const box = document.createElement("div");
  box.id = "splash";
  box.innerHTML = `
    <div class="splash-sky"></div>
    <video class="splash-video" src="eagle.mp4" muted autoplay playsinline></video>
    <div class="splash-title">
      <img src="logo-128.png" alt="">
      <div>Al-Nisour <span>Monitor</span></div>
      <small>Al-Nisour University</small>
    </div>`;
  document.body.appendChild(box);
  box.addEventListener("click", () => box.remove());     // click to skip
  // if an intro video (static/eagle.mp4) exists, play it; otherwise the photo animation runs.
  // The clip already ends on the logo and title (same intro as the phone app), so when it ends
  // the whole splash just fades away and the app opens.
  const video = box.querySelector(".splash-video");
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    setTimeout(() => box.classList.add("splash-done"), 400);
    setTimeout(() => box.remove(), 1100);
  };
  video.addEventListener("loadedmetadata", () => {
    box.classList.add("has-video");
    setTimeout(finish, Math.min(video.duration * 1000, 9000) + 300);   // in case "ended" never fires
  });
  video.addEventListener("ended", finish);
  video.addEventListener("error", () => video.remove());
  setTimeout(() => { if (!box.classList.contains("has-video")) box.classList.add("splash-done"); }, 3300);
  setTimeout(() => { if (!box.classList.contains("has-video")) box.remove(); }, 4000);
})();
