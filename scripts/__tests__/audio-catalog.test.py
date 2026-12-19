import importlib.util
import json
from pathlib import Path
import shutil
import sqlite3
import tempfile
import unittest
import wave
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('catalog', Path(__file__).resolve().parents[1] / 'audio-catalog.py')
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)


class CatalogTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / 'input'
        self.source.mkdir()
        catalog.INPUTS = (self.source,)
        catalog.OUTPUT = self.root / 'out'
        with wave.open(str(self.source / 'minta.wav'), 'wb') as audio:
            audio.setparams((1, 2, 16000, 0, 'NONE', ''))
            audio.writeframes(b'\0' * 32000)

    def test_duplicates_text_timing_refresh_search_and_error(self):
        shutil.copy(self.source / 'minta.wav', self.source / 'copy.wav')
        (self.source / 'minta.txt').write_text('Árvíztűrő tükörfúrógép')
        sidecar = self.source / 'copy.json'
        sidecar.write_text(json.dumps({'language': 'hu', 'segments': [{'text': 'Minta szó', 'start': 0, 'end': 1}]}))
        (self.source / 'invalid.mp3').write_bytes(b'bad')
        state = catalog.main('worker', self.source, 'index')
        self.assertEqual((state['clips'],state['unique_audio'],state['seconds'],state['errors']), (2,1,2.0,1))
        self.assertEqual(state['status'], 'partial')
        self.assertEqual(catalog.main('search', self.source, 'Árvíztűrő')[0]['path'], 'minta.wav')
        with sqlite3.connect(state['database']) as db:
            row = db.execute("SELECT language,segments FROM clips WHERE path='copy.wav'").fetchone()
            self.assertEqual(row[0], 'hu')
            self.assertEqual(json.loads(row[1])[0]['end'], 1)
        (self.source / 'invalid.mp3').unlink()
        with patch.object(catalog, 'gpu', side_effect=AssertionError):
            again = catalog.main('worker', self.source, 'large-v3')
            self.assertEqual(again['unchanged'], 2)
        (self.source / 'minta.wav').unlink()
        sidecar.write_text('{"text":"Másik"}')
        state = catalog.main('worker', self.source, 'index')
        self.assertEqual(state['clips'], 1)
        self.assertEqual(catalog.main('search', self.source, 'Árvíztűrő'), [])
        self.assertEqual(catalog.main('search', self.source, 'Másik')[0]['path'], 'copy.wav')

    def test_reject_outside_and_avoid_busy_gpu(self):
        with self.assertRaises(ValueError):
            catalog.source_folder(self.root)
        with patch.object(catalog.subprocess, 'check_output', side_effect=['GPU-a\n','GPU-a, 22000\nGPU-b, 16000\n']):
            self.assertEqual(catalog.gpu(), 'GPU-b')
        with patch.object(catalog.subprocess, 'check_output', side_effect=['GPU-a\n','GPU-a, 22000\nGPU-b, 450\n']):
            with self.assertRaises(RuntimeError):
                catalog.gpu()

if __name__ == '__main__':
    unittest.main()
