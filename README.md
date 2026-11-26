# 上海 · 自由飞行

v3 网页飞行的轻量发布版。浏览器解包后使用原版核心地标、建筑细节、水面和 HDR 光照数据。各贴图保留原有分辨率和像素。

- 发布目录约 40.3 MiB，包含 23 个城市区块。入口为 index.html。
- 24.6 公里地理底图由 39,909 精简为 8,778 个三角面，外围普通街区也使用精简网格。
- 本机 Edge 的实际绘图缓冲为 1920×1080，五个站点的平均帧率为 72.7–120.0 fps。

## 打开

Windows 下双击 Preview_Shanghai.bat，使用本机 Python 3。也可以把此目录交给任意静态 HTTP 服务。

GitHub Pages 发布时，把这个目录内的文件连同 .nojekyll 推到仓库发布分支的根目录，选择该分支与 / (root) 作为来源。

保留相对目录层级。浏览器通过 WebGL2 和 Gzip 流解压加载场景。

地理数据 © OpenStreetMap contributors，许可和依赖见 credits/ 及 vendor/。
