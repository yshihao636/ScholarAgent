# 第三方许可说明

ScholarAgent 自有代码按根目录 [MIT 许可](LICENSE)提供。Go 模块与 npm 包保留各自的版权、许可及附带声明。版本和完整性信息见[后端模块](backend/go.mod)、[沙箱模块](docker-sandbox/go.mod)和[前端锁文件](frontend/package-lock.json)。

| 组件 | 许可与声明 |
|---|---|
| PDF.js 3.11.174（含本地 worker） | Copyright 2023 Mozilla Foundation，见 [Apache License 2.0](frontend/public/pdfjs-license.txt) |
| PDF.js 内置字符映射 | Copyright 1990–2009 Adobe Systems Incorporated，BSD 三条款。构建产物在 `/cmaps/LICENSE.txt` 保留完整许可 |
| React、React DOM、React Flow、KaTeX 等 | MIT，版权归各上游作者 |
| Lucide 图标 | ISC，含 Feather 的 MIT 部分，见[许可原文](frontend/public/lucide-license.txt) |
| Go 工具链和扩展库、Gin、Eino 等 | 分别采用 BSD、MIT、Apache-2.0 等许可。YAML 组件随附[上游声明](third_party/yaml-NOTICE.txt) |

前端锁文件还包含 BSD、0BSD、BlueOak-1.0.0、Python-2.0、CC-BY-4.0 和 MPL-2.0 等标识，覆盖构建工具与平台可选包。分发软件或镜像时应随附实际所用组件的版权、许可及 NOTICE 文件，并履行相应许可义务。外部模型服务、论文、数据集、权重和实验仓库各有独立使用条件。

完整 Compose 的 Go 构建器、Node 构建器和后端运行镜像使用 Debian Trixie。镜像内 Git 适用 GPL-2.0，系统软件包各自的版权及许可见 `/usr/share/doc/<包名>/copyright`。分发二进制镜像时还应按相应条款提供对应源码。

核对了前端锁文件中的 445 个包条目，以及后端和沙箱依赖清单中去重后的 65 个 Go 模块版本。核对依据为包的许可声明、模块自带的许可文件或源码头。上述范围内未发现要求另购商业许可的组件。该结论不涵盖自行新增的依赖、外部服务或用户导入的材料。
