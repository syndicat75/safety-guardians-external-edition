#!/usr/bin/env python3
"""글자 크기 조절용 CSS(src/styles/font-scale.css) 생성기.
src 아래에서 쓰이는 Tailwind 고정 px 글자 클래스(text-[10px], md:text-[14px] 등)를 찾아
html[data-font-scale] 일 때 --font-scale 배율을 곱하는 규칙을 만듭니다.
새 px 글자 크기를 추가했다면 저장소 루트에서 `python3 scripts/gen-font-scale-css.py` 를 실행하세요."""
import os, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAT = re.compile(r'(?<![\w-])((?:sm|md|lg|xl):)?text-\[([0-9.]+)px\]')
BPS = {'': None, 'sm': '40rem', 'md': '48rem', 'lg': '64rem', 'xl': '80rem'}

found = {}
for d, _, files in os.walk(os.path.join(ROOT, 'src')):
    for f in files:
        if f.endswith(('.ts', '.tsx', '.js', '.jsx', '.html')):
            for m in PAT.finditer(open(os.path.join(d, f), encoding='utf-8').read()):
                bp = (m.group(1) or '').rstrip(':')
                found.setdefault(bp, set()).add(float(m.group(2)))

def esc(bp, n):
    cls = f"{bp + ':' if bp else ''}text-[{n:g}px]"
    return cls.replace(':', '\\:').replace('[', '\\[').replace(']', '\\]').replace('.', '\\.')

out = ["/**", " * @file font-scale.css",
       " * @description 글자 크기 조절(노안 지원) — 자동 생성 파일, 직접 고치지 마세요.",
       " *  - Tailwind 고정 px 글자 클래스(text-[10px] 등)를 --font-scale 배율로 키웁니다.",
       " *  - html[data-font-scale] 일 때만(기본 100% 이외) 적용되어, 기본 화면은 기존과 완전히 같습니다.",
       " *  - rem 기반 글자 클래스(text-xs 등)는 index.css 의 @theme 에서 같은 배율을 씁니다.",
       " *  - 인쇄물에는 적용하지 않습니다 (@media screen).",
       " *  재생성: python3 scripts/gen-font-scale-css.py",
       " */", "@media screen {"]
for bp, minw in BPS.items():
    sizes = sorted(found.get(bp, ()))
    if not sizes:
        continue
    rules = [f"  html[data-font-scale] .{esc(bp, n)} {{ font-size: calc({n:g}px * var(--font-scale, 1)); }}" for n in sizes]
    if minw:
        out.append(f"  @media (width >= {minw}) {{")
        out += ['  ' + r for r in rules]
        out.append("  }")
    else:
        out += rules
out.append("}")
open(os.path.join(ROOT, 'src/styles/font-scale.css'), 'w', encoding='utf-8').write('\n'.join(out) + '\n')
print('font-scale.css:', sum(len(v) for v in found.values()), 'classes')
