import base64
import io
import json
import sys
import speech_recognition as sr


def main():
    recognizer = sr.Recognizer()
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            req_id = payload.get("id")
            lang = payload.get("language", "pt-BR")
            wav_bytes = base64.b64decode(payload["wavBase64"])
            with sr.AudioFile(io.BytesIO(wav_bytes)) as source:
                audio = recognizer.record(source)
            text = recognizer.recognize_google(audio, language=lang)
            resp = {"id": req_id, "text": text}
        except sr.UnknownValueError:
            resp = {"id": req_id, "text": ""}
        except Exception as exc:
            resp = {"id": req_id, "text": "", "error": str(exc)}

        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
