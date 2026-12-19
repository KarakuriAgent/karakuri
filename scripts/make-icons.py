# アプリと Web のアイコンを、エージェントのアイコンの画像から作る。
#   python3 scripts/make-icons.py <画像> [出力先]
# 白い背景は透明にする。出力先を省くと apps/web/public と apps/mobile/assets に書く（Pillow が要る）
import sys
from PIL import Image, ImageDraw, ImageFilter
from collections import deque
src = sys.argv[1]
out = sys.argv[2] if len(sys.argv) > 2 else None
im = Image.open(src).convert("RGB")
W, H = im.size
px = im.load()
# 外側の白を、端からたどって透明にする（JPEG のにじみを見込んで少し広めに）
near_white = lambda p: min(p) > 232
bg = [[False]*H for _ in range(W)]
q = deque([(0,0),(W-1,0),(0,H-1),(W-1,H-1)])
while q:
    x,y = q.popleft()
    if x<0 or y<0 or x>=W or y>=H or bg[x][y] or not near_white(px[x,y]): continue
    bg[x][y] = True
    q.extend([(x+1,y),(x-1,y),(x,y+1),(x,y-1)])
alpha = Image.new("L", (W,H), 255)
a = alpha.load()
for x in range(W):
    for y in range(H):
        if bg[x][y]: a[x,y] = 0
alpha = alpha.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.8))
robot = im.convert("RGBA"); robot.putalpha(alpha)
robot = robot.crop(robot.getbbox())
rw, rh = robot.size
print("robot bbox", rw, rh)

def place(size, scale, bgcolor=None, radius=0):
    canvas = Image.new("RGBA", (size,size), (0,0,0,0))
    if bgcolor:
        d = ImageDraw.Draw(canvas)
        d.rounded_rectangle([0,0,size-1,size-1], radius=radius, fill=bgcolor)
    s = scale*size/max(rw,rh)
    r = robot.resize((max(1,round(rw*s)), max(1,round(rh*s))), Image.LANCZOS)
    canvas.alpha_composite(r, ((size-r.width)//2, (size-r.height)//2))
    return canvas

def mono(size, scale):
    # 輪郭と顔（濃い色）と、体の形を合わせた単色。Android のテーマのアイコンと通知用
    g = robot.convert("L")
    dark = g.point(lambda v: 255 if v < 110 else 0)
    shape = robot.getchannel("A")
    # 体は薄く塗り、濃い線ははっきり出す → 単色では、体を抜いて線だけにする
    m = Image.composite(Image.new("L", robot.size, 255), Image.new("L", robot.size, 0), dark)
    m = Image.composite(m, Image.new("L", robot.size, 0), shape)
    s = scale*size/max(rw,rh)
    m = m.resize((round(rw*s), round(rh*s)), Image.LANCZOS)
    canvas = Image.new("RGBA", (size,size), (0,0,0,0))
    white = Image.new("RGBA", m.size, (255,255,255,255)); white.putalpha(m)
    canvas.alpha_composite(white, ((size-m.width)//2, (size-m.height)//2))
    return canvas

import os
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
web = out or os.path.join(root, "apps/web/public")
app = out or os.path.join(root, "apps/mobile/assets")
for d in (web, app): os.makedirs(d, exist_ok=True)
# Web（タブ・ホーム画面に追加したとき）
place(64, 0.94).save(f"{web}/favicon.png")
place(192, 0.86, "#ffffff", 40).save(f"{web}/icon-192.png")
place(512, 0.86, "#ffffff", 108).save(f"{web}/icon-512.png")
place(512, 0.62, "#ffffff").save(f"{web}/icon-maskable-512.png")
place(180, 0.80, "#ffffff").convert("RGB").save(f"{web}/apple-touch-icon.png")
# アプリ（ランチャー・テーマのアイコン・通知）
place(1024, 0.80, "#ffffff").convert("RGB").save(f"{app}/icon.png")
place(1024, 0.64).save(f"{app}/adaptive-icon.png")
mono(1024, 0.64).save(f"{app}/adaptive-icon-monochrome.png")
mono(96, 0.92).save(f"{app}/notification-icon.png")
