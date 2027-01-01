from pathlib import Path
import hashlib, json, re, zipfile

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root/'manifest.json').read_text(encoding='utf-8-sig'))
version = manifest['version']
assert version == json.loads((root/'package.json').read_text(encoding='utf-8-sig'))['version']
assert manifest['manifestVersion'] == 2 and re.fullmatch(r'\d+\.\d+\.\d+',version)
assert manifest['id'] == 'pr-watch' and manifest['author']
assert all(manifest[k][lang].strip() for k in ('name','description','details') for lang in ('en','zh-CN'))
files = ['manifest.json','LICENSE','NOTICE','README.md','backend/index.mjs','backend/commands.mjs',
         'backend/budget.mjs','backend/status.mjs','page/daily.mjs','shared/health.mjs',
         'widget/index.mjs','widget/style.css',
         'backend/feedback.mjs','backend/issue-sync.mjs','backend/inbox.mjs',
         'backend/replace.mjs','backend/issues.mjs','page/issues.mjs','backend/github.mjs','backend/discovery.mjs','page/index.mjs','page/style.css','page/strings.mjs']
assets = ([manifest['icon']] if 'icon' in manifest else []) + manifest.get('screenshots',[])
assert len(manifest.get('screenshots',[])) <= 4
out = root / 'dist'
out.mkdir(exist_ok=True)
archive = out / f"{manifest['id']}-{version}.zip"
manual = []
with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED) as z:
    for name in files + assets:
        file = root/name
        assert file.resolve().is_relative_to(root) and not file.is_symlink()
        data = file.read_bytes()
        if name in assets:
            assert data[:8]==b'\x89PNG\r\n\x1a\n'
            assert len(data) <= (128 if name==manifest.get('icon') else 512)*1024
            (out/file.name).write_bytes(data)
        elif name.endswith('.mjs'):
            assert not re.search(rb'\beval\s*\(|\bnew\s+Function\b',data), name
            if re.search(rb'\bchild_process\b',data): manual.append(name)
        meta=zipfile.ZipInfo(name,(2026,1,1,0,0,0))
        meta.compress_type=zipfile.ZIP_DEFLATED
        meta.external_attr=0o100644 << 16
        z.writestr(meta,data)
assert manual == ['backend/commands.mjs'], manual
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    assert set(z.namelist()) == set(files+assets)
    for key in ('page','backend','widget'): assert manifest[key]['entry'] in z.namelist()
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
(archive.with_suffix('.sha256')).write_text(f'{digest}  {archive.name}\n',encoding='ascii')
print(archive.name,archive.stat().st_size,'bytes',digest,'Manual review required:',manual)
