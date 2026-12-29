import hashlib, json, pathlib
root = pathlib.Path('ui/official')
manifest = {}
for file in sorted(root.rglob('*')):
    if file.is_file():
        relative = file.relative_to(root)
        source = pathlib.Path('staging/ui-dist') / relative if str(relative) in ('app.js', 'app.css') else file
        data = source.read_bytes()
        manifest[str(file.relative_to(root))] = [hashlib.sha256(data).hexdigest(), len(data)]
for name in ['intro-renewal.webp','juicebox.wasm','verify.js','verify.html','a2aroom-agent.mjs']:
    data = (pathlib.Path('staging/ui-dist')/name).read_bytes()
    manifest[name] = [hashlib.sha256(data).hexdigest(),len(data)]
for name in ['room-title.woff2', 'OFL.txt']:
    data = (pathlib.Path('staging/fonts') / name).read_bytes()
    manifest[name] = [hashlib.sha256(data).hexdigest(), len(data)]
for file in sorted(pathlib.Path('staging/lp/dist').glob('*')):
    data = file.read_bytes()
    manifest['lp/'+file.name] = [hashlib.sha256(data).hexdigest(), len(data)]
pathlib.Path('staging/assets.json').write_text(json.dumps(manifest,indent=2)+'\n')
