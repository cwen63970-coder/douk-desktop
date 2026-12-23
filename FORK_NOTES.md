# DouK Desktop fork notes

本仓库 fork 自 [JoeanAmier/TikTokDownloader](https://github.com/JoeanAmier/TikTokDownloader)
（DouK-Downloader V5.8），遵循 GNU General Public License v3.0（见 `license`）。

## 与上游的差异

- `src/custom/internal.py`：`VOLUME` 支持通过环境变量 `DOUK_VOLUME` 指定（桌面 sidecar 使用）。
- `src/downloader/download.py`：新增可选 `event_hook` / `cancel_event` 进度与取消钩子；未设置时行为与上游一致。
- `src/desktop/`：桌面 sidecar 层（FastAPI + WebSocket + 任务队列 + 设置桥 + 作品档案），设计与实施文档位于仓库外的项目 `docs/` 目录。
- `desktop/`：Electron + React 可视化界面（Douzy 风格三栏工作台，仅保留抖音 / TikTok 下载功能）。
- `sidecar_entry.py` / `setup_sidecar.py`：sidecar 入口与 cx_Freeze 打包配置。
- `tests/desktop/`：新增桌面层测试。

## 构建

```bash
# 在仓库根目录（使用 ../build/venv）
python sidecar_entry.py --volume <数据目录> --port <端口> --token <令牌>
python setup_sidecar.py build_exe --build-exe ../build/sidecar
cd desktop && pnpm install && pnpm build:win
```

## 许可

GNU General Public License v3.0。原始版权归 JoeanAmier 及贡献者所有；
桌面端修改同样以 GPL-3.0 提供，不含任何 Douzy 品牌素材。
