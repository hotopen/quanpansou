# vendored 第三方代码

本目录存放**原样复制、不参与构建**的第三方单文件，用于满足零依赖约束。

| 文件 | 来源 | 版本 | 许可 | 用途 |
|---|---|---|---|---|
| `qrcode.mjs` | `qrcode-generator`（npm） | 2.0.4 | MIT | 生成二维码矩阵（后端出 PNG） |

## 说明

- 未做任何修改，`node --check` 与上游一致
- 升级方式：`npm pack qrcode-generator@<version>` → 解包 → 覆盖 `dist/qrcode.mjs`
- 它只做「文本 → 模块矩阵」，PNG 编码由 `src/server/lib/qr.mjs` 自己实现（`node:zlib`）

MIT 许可要求保留版权声明，原文见包内 `README.md`：

> Copyright (c) 2009 Kazuhiko Arase