"""Build a self-contained local gallery from the isolated UI audit."""
import base64
from html import escape
import json
import re
from related_tests import BROWSERS, WEB


def report(directory):
    pages = directory/'pages'
    results = json.loads((directory/'results.json').read_text())
    required = set(' '.join(BROWSERS.values()).split()) | {'annotations'}
    rows = []
    failed = []
    for name in sorted(required):
        path = directory/(name+'.e2e.mjs.jsonl')
        if results.get(name) != 0 or not path.is_file():
            failed.append(name)
        if path.is_file():
            rows.extend((*json.loads(line), name) for line in path.read_text().splitlines())
    routes = json.loads((pages/'pages.json').read_text()) if (pages/'pages.json').exists() else []
    source = (WEB/'public/index.html').read_text()
    ids = set(re.findall(r'data-settings-page="([^"]+)"', source))
    dialogs = set(re.findall(r'<dialog\b[^>]*\bid="([^"]+)"', source))
    missing = sorted(f'{device}/{page}' for device in ('desktop','mobile') for page in ids
                     if not any(r['device']==device and r['id']==page for r in routes))
    covered = {r[2] for r in rows if r[1]=='surface'}
    openers = {r[3] for r in rows if r[1]=='opener'}
    exercised = {r[3] for r in rows if r[1] in ('click','expanded')}
    issues = [*failed, *missing, *sorted(dialogs-covered), *sorted(openers-exercised)]
    issues.extend(f'{a} {b} {c} {d} ({e})' for a,b,c,d,e in rows if b in ('separator','overflow','viewport'))
    issues.extend(f"{r['device']} {r['id']} {r['clipped']}" for r in routes if r['overflow'] or r['clipped'])
    captions = {}
    for r in routes:
        for index, file in enumerate(r['images']):
            if not (pages/file).is_file():
                issues.append(file)
            extra = r['opened'][index-1] if 0 < index <= len(r['opened']) else ''
            device = '手机' if r['device']=='mobile' else '桌面'
            captions[file] = f"{device} / {r['title']} {extra}".strip()
    images = sorted(pages.glob('*.png'))
    stats = {
        '隔离用例':f'{len(required)-len(failed)}/{len(required)}',
        '设置页与尺寸':f'{len(routes)}/{2*len(ids)}',
        '固定弹窗':f'{len(dialogs & covered)}/{len(dialogs)}',
        '入口标签':f'{len(openers & exercised)}/{len(openers)}',
        '折叠区展开':sum(len(r['opened']) for r in routes),
        '截图':len(images),
        '待处理':len(issues),
    }
    def lines(items):
        return ''.join('<li>'+escape(item)+'</li>' for item in items)
    html = ['''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>WebUI 界面巡检</title><style>
body{background:#f3f6f7;color:#19343d;font:15px/1.65 system-ui;margin:auto;max-width:1200px;padding:3vw}
header,details,figure{background:white;padding:18px;border-radius:13px;margin:12px 0}
h1{font-size:26px;margin:0}nav{display:flex;gap:18px;flex-wrap:wrap}b{display:block;font-size:23px;color:#01695f;font-variant-numeric:tabular-nums}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(335px,100%),1fr));gap:14px}
img{width:100%;height:290px;object-fit:contain;cursor:zoom-in}figcaption,li{overflow-wrap:anywhere}
figure:target{grid-column:1/-1}figure:target img{height:auto;max-height:none}figure:target a{cursor:zoom-out}
input{font:inherit;padding:10px;border-radius:8px;border:1px solid #adbec4;width:90%}summary{cursor:pointer;font-weight:bold}
</style><header><h1>WebUI 界面巡检</h1><p>模拟数据，桌面与手机视口。检查间隔号、内容溢出、弹窗越界和可见入口。入口按名称或控件 ID 去重，点击或观察到展开均计入，同名入口及不同权限组合可能合并。</p><nav>''']
    html.extend(f'<div>{key}<b>{value}</b></div>' for key,value in stats.items())
    html.append('</nav></header>')
    for title,items in [
        ('未通过或未触发', issues),
        ('测试清单', sorted(required)),
        ('带数字的纯文本候选，需要区分固定说明和外部原文', sorted({f'{r[4]} / {r[2]} / {r[3]}' for r in rows if r[1]=='mixed'})),
        ('弹窗、浮层及面板', sorted({f'{r[4]} / {r[0]} / {r[2]} {r[3]}' for r in rows if r[1] in ('surface','panel')})),
        ('已触发的入口',sorted(openers & exercised)),
    ]:
        html.append(f'<details><summary>{title} ({len(items)})</summary><ul>{lines(items)}</ul></details>')
    html.append('<p>点击截图放大。按名称或文件名查找页面。</p><input aria-label="查找截图" placeholder="查找截图"><main>')
    for i,path in enumerate(images):
        data = base64.b64encode(path.read_bytes()).decode()
        title = escape(captions.get(path.name,'其他界面')+' / '+path.name)
        html.append(f'<figure id="p{i}"><figcaption>{title}</figcaption><a href="#p{i}"><img loading="lazy" alt="{title}" src="data:image/png;base64,{data}"></a></figure>')
    html.append('''</main><script>
document.querySelector('input').oninput=e=>document.querySelectorAll('figure').forEach(f=>{
  f.hidden=!f.textContent.toLowerCase().includes(e.target.value.toLowerCase().trim());
});
document.querySelectorAll('figure a').forEach(a=>a.onclick=e=>{
  if(location.hash===a.hash){e.preventDefault();history.replaceState(null,'',location.href.split('#')[0]);a.scrollIntoView()}
});
</script></html>''')
    (directory/'report.html').write_text(''.join(html), encoding='utf-8')
    print(stats)
    if issues:
        print(issues[:10])
    return int(bool(issues))
