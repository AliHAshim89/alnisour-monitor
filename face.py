"""
Unknown-person alert: watches a camera (the Hikvision over RTSP, or this PC's webcam for testing),
finds faces once a second and compares them with the team's enrolled faces.
An unknown face -> snapshot saved, alarm + bell, and a phone notification with the picture.

Needs OpenCV (opencv-contrib-python-headless) and two models in data/models:
  face_detection_yunet_2023mar.onnx   (finds faces)
  face_recognition_sface_2021dec.onnx (tells who it is)
Everything stays on this PC: faces and snapshots are saved in data/faces and data/intruders.
"""
import base64
import json
import os
import re
import threading
import time

try:
    import cv2
    import numpy as np
except ImportError:          # OpenCV not installed yet: the feature shows how to install it
    cv2 = np = None

import alerts

SAME_PERSON = 0.363          # SFace cosine score: at or above = the same person


class FaceWatcher:
    def __init__(self, base_dir, db, get_config):
        self.dir = os.path.join(base_dir, "data")
        self.models = os.path.join(self.dir, "models")
        self.faces_dir = os.path.join(self.dir, "faces")
        self.snap_dir = os.path.join(self.dir, "intruders")
        for d in (self.faces_dir, self.snap_dir):
            os.makedirs(d, exist_ok=True)
        self.db = db
        self.get_config = get_config
        self.state = {"running": False, "error": None, "last_frame": None, "faces_now": 0, "source": None}
        self.frame_jpg = None            # latest picture with the face boxes drawn (for the cam tab)
        self.raw_jpg = None
        self.last_alert = 0
        self.last_unknown = 0
        self.known = {}                  # name -> [feature vectors]
        self.lock = threading.Lock()
        self.detector = self.recognizer = None
        threading.Thread(target=self.loop, daemon=True).start()

    # ----- setup -----

    def missing(self):
        """What is still needed before face recognition can run (empty list = ready)."""
        global cv2, np
        need = []
        if cv2 is None:
            try:            # installed while the program was running: use it without a restart
                import cv2 as _cv2, numpy as _np
                cv2, np = _cv2, _np
            except ImportError:
                need.append("OpenCV (pip install opencv-contrib-python-headless numpy)")
        for m in ("face_detection_yunet_2023mar.onnx", "face_recognition_sface_2021dec.onnx"):
            if not os.path.isfile(os.path.join(self.models, m)):
                need.append(f"model {m} in data/models")
        return need

    def load_models(self):
        if self.detector is None:
            self.detector = cv2.FaceDetectorYN.create(
                os.path.join(self.models, "face_detection_yunet_2023mar.onnx"), "", (320, 320), 0.85, 0.3, 50)
            self.recognizer = cv2.FaceRecognizerSF.create(
                os.path.join(self.models, "face_recognition_sface_2021dec.onnx"), "")
        self.load_known()

    def load_known(self):
        known = {}
        for name in os.listdir(self.faces_dir):
            p = os.path.join(self.faces_dir, name)
            if os.path.isdir(p):
                known[name] = [np.load(os.path.join(p, f)) for f in os.listdir(p) if f.endswith(".npy")]
        with self.lock:
            self.known = known

    # ----- faces -----

    def faces_in(self, img):
        h, w = img.shape[:2]
        self.detector.setInputSize((w, h))
        _, faces = self.detector.detect(img)
        return [] if faces is None else list(faces)

    def feature(self, img, face):
        return self.recognizer.feature(self.recognizer.alignCrop(img, face))

    def who(self, feat):
        """(name, score) of the best enrolled match, or (None, best score) if nobody matches."""
        best, best_name = -1.0, None
        with self.lock:
            for name, feats in self.known.items():
                for f in feats:
                    s = self.recognizer.match(feat, f, cv2.FaceRecognizerSF_FR_COSINE)
                    if s > best:
                        best, best_name = s, name
        return (best_name, best) if best >= SAME_PERSON else (None, best)

    def enroll(self, name, image_b64):
        """Save one face of a team member (from a photo or a webcam capture)."""
        if self.missing():
            return False, "Face recognition is not installed yet: " + "; ".join(self.missing())
        name = re.sub(r"[^\w .-]", "", name).strip()[:40]
        if not name:
            return False, "Write the person's name"
        self.load_models()
        data = base64.b64decode(image_b64.split(",")[-1])
        img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            return False, "This is not a picture"
        faces = self.faces_in(img)
        if not faces:
            return False, "No face found — look straight at the camera, come a bit closer, and make sure there is light"
        if len(faces) > 1:
            return False, f"{len(faces)} faces in the picture — only the person being added should be in front of the camera"
        folder = os.path.join(self.faces_dir, name)
        os.makedirs(folder, exist_ok=True)
        n = len([f for f in os.listdir(folder) if f.endswith(".npy")]) + 1
        np.save(os.path.join(folder, f"face{n}.npy"), self.feature(img, faces[0]))
        x, y, w, h = [int(v) for v in faces[0][:4]]
        cv2.imwrite(os.path.join(folder, f"face{n}.jpg"), img[max(0, y):y + h, max(0, x):x + w])
        self.load_known()
        return True, f"Saved face {n} of {name}"

    def capture_webcam(self):
        """A picture from this PC's webcam, taken by the program itself (works from any browser, even a phone).
        If the alert is already watching the webcam, its newest picture is used."""
        if self.missing():
            return None, "Face recognition is not installed yet"
        if self.state.get("running") and self.state.get("source") == "PC webcam" and self.raw_jpg:
            return self.raw_jpg, None
        cap = cv2.VideoCapture(0, cv2.CAP_DSHOW)
        if not cap.isOpened():
            return None, "Cannot open this PC's webcam (is another program using it?)"
        try:
            for _ in range(8):           # the first pictures of a webcam are often dark
                cap.read()
            ok, img = cap.read()
        finally:
            cap.release()
        if not ok:
            return None, "The webcam gave no picture"
        ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
        return jpg.tobytes(), None

    def forget(self, name):
        folder = os.path.join(self.faces_dir, os.path.basename(name))
        if os.path.isdir(folder):
            for f in os.listdir(folder):
                os.remove(os.path.join(folder, f))
            os.rmdir(folder)
        self.load_known()

    def known_list(self):
        out = []
        for name in sorted(os.listdir(self.faces_dir)):
            p = os.path.join(self.faces_dir, name)
            if os.path.isdir(p):
                out.append({"name": name, "photos": len([f for f in os.listdir(p) if f.endswith(".npy")])})
        return out

    # ----- watching the camera -----

    def open_source(self, fc, cfg):
        if fc.get("source", "webcam") == "webcam":
            cap = cv2.VideoCapture(int(fc.get("webcam_index", 0)), cv2.CAP_DSHOW)
            label = "PC webcam"
        else:
            cap = cv2.VideoCapture(fc.get("rtsp_url", ""), cv2.CAP_FFMPEG)
            label = "IP camera"
        if not cap.isOpened():
            raise OSError(f"Cannot open the {label}")
        return cap, label

    def loop(self):
        cap, cap_key = None, None
        while True:
            cfg = self.get_config()
            fc = cfg.get("face_alert", {})
            on = fc.get("enabled") and not cfg.get("paused") and not self.missing()
            key = (fc.get("source"), fc.get("rtsp_url"), fc.get("webcam_index"))
            if not on or key != cap_key:
                if cap is not None:
                    cap.release()
                cap, cap_key = None, None
                self.state["running"] = False
                if not on:
                    self.state["error"] = ("Not installed: " + "; ".join(self.missing())) if self.missing() else None
                    time.sleep(2)
                    continue
            try:
                if cap is None:
                    self.load_models()
                    cap, self.state["source"] = self.open_source(fc, cfg)
                    cap_key = key
                ok, img = cap.read()
                if not ok:
                    raise OSError("No picture from the camera")
                self.state.update(running=True, error=None, last_frame=time.time())
                self.check(img, fc, cfg)
            except Exception as e:
                self.state.update(running=False, error=str(e))
                if cap is not None:
                    cap.release()
                cap, cap_key = None, None
                time.sleep(5)
                continue
            # read for ~1 s, keeping the stream fresh, then check the newest picture again
            end = time.time() + fc.get("interval_seconds", 1)
            while time.time() < end:
                cap.grab()
                time.sleep(0.05)

    def check(self, img, fc, cfg):
        ok, raw = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
        self.raw_jpg = raw.tobytes() if ok else None      # clean picture (for adding a face while watching)
        faces = self.faces_in(img)
        self.state["faces_now"] = len(faces)
        unknown = []
        for f in faces:
            name, score = self.who(self.feature(img, f))
            x, y, w, h = [int(v) for v in f[:4]]
            color = (80, 200, 120) if name else (60, 60, 230)
            cv2.rectangle(img, (x, y), (x + w, y + h), color, 2)
            cv2.putText(img, f"{name or 'UNKNOWN'} {score:.2f}", (x, max(15, y - 8)), cv2.FONT_HERSHEY_SIMPLEX, 0.6, color, 2)
            if not name:
                unknown.append(score)
        cv2.putText(img, time.strftime("%Y-%m-%d %H:%M:%S"), (10, 25), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
        ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
        if ok:
            self.frame_jpg = jpg.tobytes()
        if unknown:
            self.last_unknown = time.time()
            if time.time() - self.last_alert >= fc.get("cooldown_seconds", 60):   # don't spam for the same person
                self.last_alert = time.time()
                self.alert(cfg, len(faces), len(unknown))

    def alert(self, cfg, faces, unknown):
        name = time.strftime("%Y%m%d-%H%M%S") + ".jpg"
        with open(os.path.join(self.snap_dir, name), "wb") as f:
            f.write(self.frame_jpg)
        self.db.add_face_event(time.time(), unknown, faces, name, self.state.get("source") or "")
        self.db.audit("system", "unknown person detected", f"{unknown} unknown face(s), picture {name}")
        alerts.notify_file(cfg, f"🚨 UNKNOWN PERSON at the camera ({self.state.get('source')})\n"
                                f"🕒 {time.strftime('%H:%M:%S')} · {unknown} unknown face(s)", self.frame_jpg, "intruder.jpg")

    def snapshot_path(self, name):
        p = os.path.join(self.snap_dir, os.path.basename(name))
        return p if os.path.isfile(p) else None

    def status(self):
        fc = self.get_config().get("face_alert", {})
        return dict(self.state, missing=self.missing(), known=self.known_list(),
                    enabled=bool(fc.get("enabled")), source_setting=fc.get("source", "webcam"),
                    alert_active=time.time() - self.last_unknown < 120,
                    # the website copy has no camera next to it: faces are added and watched on the PC
                    cloud=os.environ.get("NETMONITOR_ROLE") == "server")
