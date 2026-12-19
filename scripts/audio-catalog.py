"""Local Hangtár indexing worker. No writes in the source tree."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import resource
import sqlite3
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
INPUTS = (ROOT / 'agents/hangtar/input', Path('/home/sarpba/2TB_SSD/audio_database'))
OUTPUT = ROOT / 'store/audio-catalogs'
AUDIO = {'.mp3', '.wav', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.aiff', '.wma', '.webm'}
MODELS = {'large-v3', 'medium', 'small'}


def source_folder(value):
    source = Path(value).resolve(strict=True)
    if not source.is_dir() or not any(source.is_relative_to(base) for base in INPUTS):
        raise ValueError('A forrás legyen a hangtar/input vagy az audio_database alatt.')
    return source


def save(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False))
    tmp.replace(path)


def gpu():
    def rows(fields):
        return subprocess.check_output(['nvidia-smi', '--query-' + fields,
                                        '--format=csv,noheader,nounits'], text=True, timeout=10).splitlines()
    busy = set(rows('compute-apps=gpu_uuid'))
    available = []
    for row in rows('gpu=uuid,memory.free'):
        uuid, free = row.split(',')
        if uuid not in busy and int(free) >= 10240:
            available.append((int(free), uuid))
    if not available:
        raise RuntimeError('Nincs szabad GPU legalább 10 GiB szabad memóriával. Később folytatható.')
    return max(available)[1]


class Transcriber:
    def __init__(self, model):
        self.model = model
        self.engine = None

    def close(self):
        if self.engine is not None:
            self.engine.model.unload_model()
            self.engine = None

    def run(self, path):
        if self.engine is None:
            # Only the model identifier reaches the downloader. No source path or audio.
            os.environ['CUDA_VISIBLE_DEVICES'] = gpu()
            from faster_whisper.utils import download_model
            try:
                local = download_model(self.model, local_files_only=True)
            except FileNotFoundError:
                local = None
            if not local or not (Path(local) / 'model.bin').is_file():
                download = subprocess.run([sys.executable, '-c',
                    'import sys; from faster_whisper.utils import download_model; download_model(sys.argv[1], use_auth_token=False)',
                    self.model], cwd=ROOT, timeout=3600,
                    env=dict(os.environ, HF_HUB_OFFLINE='0', HF_HUB_DISABLE_IMPLICIT_TOKEN='1'))
                if download.returncode:
                    raise RuntimeError('A Whisper modell letöltése sikertelen.')
                if os.environ['CUDA_VISIBLE_DEVICES'] != gpu():
                    raise RuntimeError('A szabad GPU megváltozott, indítsd újra az indexelést.')
            from faster_whisper import WhisperModel
            self.engine = WhisperModel(self.model, device='cuda', compute_type='float16', local_files_only=True)
        import numpy as np
        command = ['ffmpeg', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
                   '-i', str(path), '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-']
        segments = []
        offset = 0
        with subprocess.Popen(command, stdout=subprocess.PIPE) as proc:
            try:
                while data := proc.stdout.read(16000 * 4 * 300):
                    audio = np.frombuffer(data, dtype='<f4')
                    parts, info = self.engine.transcribe(audio, language='hu', vad_filter=True)
                    segments.extend(dict(start=part.start + offset, end=part.end + offset, text=part.text.strip())
                                    for part in parts)
                    offset += len(audio) / 16000
            except BaseException:
                proc.terminate()
                raise
            if proc.wait() != 0:
                raise ValueError('FFmpeg dekódolási hiba')
        return segments


def fingerprint(files):
    return json.dumps([(p.stat().st_size, p.stat().st_mtime_ns) if p else None for p in files])


def metadata(p):
    data = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'a:0',
        '-show_entries', 'stream=codec_name,sample_rate,channels:format=duration', '-of', 'json', str(p)
    ], timeout=60))
    stream = data['streams'][0]
    duration = float(data['format']['duration'])
    if duration <= 0:
        raise ValueError('Érvénytelen időtartam')
    with p.open('rb') as audio:
        sha = hashlib.file_digest(audio, 'sha256').hexdigest()
    return sha, duration, stream['codec_name'], int(stream['sample_rate']), stream['channels']


def read_labels(txt, js):
    text = txt.read_text(encoding='utf-8-sig').strip() if txt else ''
    data = json.loads(js.read_text(encoding='utf-8-sig')) if js else {}
    segments = data.get('segments', [])
    if not isinstance(segments, list):
        raise ValueError('Hibás segments mező')
    if not text:
        text = str(data.get('text') or '').strip() or ' '.join(s['text'].strip() for s in segments).strip()
    return text, segments, data.get('language')


def index(source, folder, model, state):
    db = sqlite3.connect(folder / 'audio.sqlite')
    db.executescript('''
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS clips (
          path TEXT PRIMARY KEY, signature TEXT, sha256 TEXT, duration REAL, codec TEXT,
          sample_rate INTEGER, channels INTEGER, transcript TEXT, segments TEXT,
          language TEXT, origin TEXT, seen INTEGER
        );
        CREATE INDEX IF NOT EXISTS content_hash ON clips(sha256);
        CREATE TABLE IF NOT EXISTS errors (path TEXT PRIMARY KEY, problem TEXT);
        CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(path,transcript);
    ''')
    db.execute('DELETE FROM errors')
    run = time.time_ns()
    engine = Transcriber(model)
    def fail(err):
        raise err
    try:
        for directory, _, filenames in os.walk(source, onerror=fail):
            for filename in filenames:
                p = Path(directory) / filename
                if p.suffix.lower() not in AUDIO or p.is_symlink() or not p.is_file():
                    continue
                key = str(p.relative_to(source))
                state['processed'] += 1
                try:
                    txt, js = [x if not x.is_symlink() and x.is_file() else None
                               for x in (p.with_suffix('.txt'), p.with_suffix('.json'))]
                    sig = fingerprint([p, txt, js])
                    row = db.execute('SELECT rowid,signature,origin FROM clips WHERE path=?', (key,)).fetchone()
                    if row and row[1] == sig and (model == 'index' or row[2] != 'missing'):
                        db.execute('UPDATE clips SET seen=? WHERE path=?', (run, key))
                        state['unchanged'] += 1
                    else:
                        meta = metadata(p)
                        text, parts, language = read_labels(txt, js)
                        origin = 'sidecar' if text else 'missing'
                        if not text and model != 'index':
                            parts = engine.run(p)
                            text = ' '.join(part['text'] for part in parts)
                            language, origin = 'hu', 'whisper-' + model
                        if sig != fingerprint([p, txt, js]):
                            raise ValueError('A forrás feldolgozás közben megváltozott')
                        if row:
                            db.execute('DELETE FROM words WHERE rowid=?', (row[0],))
                        cur = db.execute('INSERT OR REPLACE INTO clips VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                            (key, sig, *meta, text, json.dumps(parts, ensure_ascii=False), language, origin, run))
                        db.execute('INSERT INTO words(rowid,path,transcript) VALUES(?,?,?)', (cur.lastrowid, key, text))
                    db.execute('DELETE FROM errors WHERE path=?', (key,))
                except (ValueError, KeyError, TypeError, IndexError, AttributeError, subprocess.SubprocessError) as err:
                    db.execute('INSERT OR REPLACE INTO errors VALUES(?,?)', (key, str(err)[:300]))
                    state['errors'] += 1
                if state['processed'] % 50 == 0:
                    db.commit()
                    save(folder / 'status.json', state)
        if not state['processed']:
            raise ValueError('A forrásban nincs támogatott hangfájl.')
        db.execute('DELETE FROM words WHERE rowid IN (SELECT rowid FROM clips WHERE seen<>?)', (run,))
        db.execute('DELETE FROM clips WHERE seen<>?', (run,))
        db.commit()
        state['clips'], state['unique_audio'], state['seconds'], state['without_text'] = db.execute(
            "SELECT count(*),count(DISTINCT sha256),round(sum(duration),2),sum(transcript='') FROM clips").fetchone()
        if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise RuntimeError('SQLite ellenőrzési hiba')
    finally:
        db.close()
        engine.close()


def main(action, source, value):
    source = source_folder(source)
    folder = OUTPUT / hashlib.sha256(os.fsencode(source)).hexdigest()[:24]
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    status = folder / 'status.json'
    database = folder / 'audio.sqlite'
    if action == 'search':
        if not value.strip() or len(value) > 250 or not database.exists():
            raise ValueError('Adj meg keresőkifejezést és indexelt mappát.')
        with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db:
            query = '"' + value.replace('"', '""') + '"'
            result = db.execute("""SELECT clips.path,duration,origin,snippet(words,1,'[',']','…',16)
                 FROM words JOIN clips ON clips.rowid=words.rowid WHERE words MATCH ? LIMIT 20""", (query,))
            return [dict(path=p, seconds=d, origin=o, excerpt=t[:300]) for p,d,o,t in result]
    if action == 'worker':
        state = dict(status='running', database=str(database), processed=0, errors=0, unchanged=0, mode=value)
        save(status, state)
        try:
            index(source, folder, value, state)
            state['status'] = 'partial' if state['errors'] else 'done'
        except Exception as err:
            state.update(status='failed', reason=str(err)[:400])
        save(status, state)
        return state
    with (OUTPUT / 'build.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            busy = False
        except BlockingIOError:
            busy = True
        if action == 'status':
            state = json.loads(status.read_text()) if status.exists() else {'status':'not_started'}
            if state['status'] in ('starting','running') and not busy:
                state['status'] = 'interrupted'
            return state
        if action != 'start' or value not in MODELS | {'index'}:
            raise ValueError('Ismeretlen feldolgozási mód')
        if busy:
            return {'status': 'busy'}
        env = dict(os.environ, HF_HUB_OFFLINE='1', OPENBLAS_NUM_THREADS='1')
        libs = [*Path.home().glob('.local/share/pipx/venvs/openai-whisper/lib/python*/site-packages/nvidia/cudnn/lib'),
                '/usr/local/lib/ollama/cuda_v12']
        env['LD_LIBRARY_PATH'] = ':'.join(str(d) for d in [*libs,env.get('LD_LIBRARY_PATH')] if d)
        save(status, {'status':'starting','database':str(database)})
        with (folder / 'worker.log').open('w') as log:
            subprocess.Popen([sys.executable, __file__, 'worker', str(source), value],
                stdin=subprocess.DEVNULL, stdout=log, stderr=log, env=env,
                start_new_session=True, pass_fds=(lock.fileno(),))
        return {'status':'started', 'database':str(database)}


if __name__ == '__main__':
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    try:
        print(json.dumps(main(*sys.argv[1:]), ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'status':'failed','reason':str(error)[:400]}))
        sys.exit(1)
