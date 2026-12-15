# Objective 3 · 第二阶段实施清单

页面入口为 [index.html](index.html)，目标地址为 https://robosafe-lab.github.io/aiboost/objective3/ 。保持 O2 的英文单页形式。所有路径相对于 objective3/，通过 HTTP 读取。GitHub Pages 只分发静态文件，Python、SQLite、CSV、仿真器都留在离线端。

## 当前设计边界

- [data/preview.json](data/preview.json) 有 2 类冲突、3 个行为变体、4 个参数组，每组 12 行人工示意数据。速度、间距、时刻、起止坐标和边缘分箱已写入 JSON。范围是示例极值。页面仅做选择、显示和匀速插值。
- 黄色点、参数表、Value set 片段、回放和核验区对应同一行。XML 仅说明结构。正式发布时替换示例和片段，确认各项来源后再移除预览提示。
- 目前可下载示例 JSON。app.js 的 downloads 已预留 group.files 的 road/template/distribution/bundle 和 row.files 的 road/scenario/bundle 静态链接。没有文件就显示 Pending。
- 本轮不做概率采样。正式展示先使用已有可达样本中有明确来源、可复现的实例。模型重建、观测轨迹、仿真输出分别标注，不把重建结果称为实测事故。

## 1. 离线导出与索引

在 CrashScenarioReconstruction/scenario_visualization 侧补离线导出器，参考 viewer.py、build_mapping.py、utils.py 和 sample_column_definitions.json。读取 output/scenario_cache.sqlite 与其引用的 samples_file。网站仓库仅提交允许公开的衍生文件。

| 建议路径 | 需要导出的字段或内容 |
|---|---|
| data/index.json | 快照版本、各阶段数量及分母、功能场景和行为变体 ID、名称、参与者、冲突类型、路口、填充及导出状态、详情相对路径 |
| data/logical/{id}.json | 行为说明、环境、原型、参数组、来源与借用关系、单位、范围、依赖和公式、文件清单及 XML 摘录 |
| data/stats/{id}/{set}/{scope}/index.json | 参数清单、有效数、均值、极值、分箱边界与计数、可选参数对及数据路径 |
| 同目录下 {pair}.json | 两轴元数据、配对数、两种相关系数、散点或二维计数矩阵、裁切数、模板范围和类别图例 |
| data/cases/{case}/scene.json | 稳定来源键、完整赋值、坐标系、道路折线、车道边界、参与者尺寸、类型与朝向、分时轨迹、关键事件和下载路径 |
| data/cases/{case}/checks.json | 每款工具的版本、输入文件哈希、时间步、状态、参考值、实测值、误差、日志与截图链接 |

- [ ] 用上述索引替换 init 里的固定三参数和示例选择器。级联筛选功能场景、逻辑场景、参数组和样本口径，支持搜索、无填充状态、深链接和浏览器后退。总览显示已填充、可导出和已验证数量，分开统计。
- [ ] 以 logical_id、set_id、源行 ID 标识实例。可达序号另存，避免换筛选条件后错配。未生成实例的点仍可查看参数，明确提示没有回放。切换时清除上一行的链接和验证结果。
- [ ] 离线分片，按选择加载。剔除本机路径、原始敏感字段、受限轨迹与大日志。发布目录附版本、数据授权、引用和构建说明。

## 2. 分布和依赖

- [ ] 沿用本地查看器的三个独立口径 all、reachable=True、split=fill。单变量按列剔除空值和非有限值，联合分布仅保留同一行中两列均有效的记录。单列与配对样本量分别标注。
- [ ] 每个参数组离线计算有效参数对。最多 1500 行展示可公开的散点，支持分类着色。更多行输出 40 × 40 热力图、对数色阶、0.5%–99.5% 轴范围及范围外数量。点击格子列出对应的已发布实例，禁止把格子中心当样本。
- [ ] 展示 Pearson、Spearman、同组抽取、条件依赖、独立或公式推导，关联实际来源。常量列相关系数显示不可用。只在显式映射成立时绘制模板虚线框，区分模板范围和样本极值。借用数据注明原变体并避免重复计数。

## 3. 表达、文件与具体场景

- [ ] 依据 openscenario_template_rules.md，衔接 osc_adapters.py、osc_roads.py、openscenario_builder.py、export_parameter_value_sets.py。把实际道路、参数声明、实体、初始状态、动作、触发和停止条件映射到网页讲解。按结构差异拆模板。
- [ ] 逻辑场景提供道路 .xodr、参数化模板 .xosc、含完整可达行的 ValueSetDistribution .xosc 和保留相对目录的 ZIP。确认 ScenarioFile → 模板、LogicFile → 道路。页面摘录取自同一批文件。
- [ ] 具体场景导出已绑定该行参数的独立 .xosc 和匹配的 .xodr，另附可直接解压的 ZIP、清单和复现命令。实例有独立道路时随实例导出。单独运行不得回落到模板第一行。
- [ ] 用 scene.json 替换 road 和 draw 的双车示意。按真实时间戳绘制路口、弯道、多参与方和旋转轮廓，提供缩放、平移、关键时刻跳转、速度与间距读数、参考和仿真轨迹叠加。保留上一条、下一条与进度控制。

## 4. 外部软件实测与验收

- [ ] 参考 model_reference.py 和 run_esmini.py，先离线得到参考接触对、时刻和轨迹，再对最终 ZIP 解压后的文件执行 esmini。记录工具版本、固定时间步、道路警告及错误日志。沿用项目默认时间差 ≤ 0.005 s、接触前中心位置最大偏差 ≤ 0.02 m，随报告保存实际阈值。
- [ ] 第二款独立工具候选为 IPG CarMaker 或 VTD。确定可用授权和具体版本后，核实所用标准版本、动作、分布文件支持范围。分别实测道路加载、逻辑模板与分布导入、具体实例执行。仅成功载入地图不能判为完整通过。
- [ ] 将 checks.json 接入核验表。区分通过、失败、未运行、不支持，列出接触对、时间差、位置误差、版本、日志和截图。历史批量结果不能替代当前下载文件的运行证据。
- [ ] 补测试代码覆盖源行对应、计数一致性、XML 相对引用、ZIP 独立性、回放时间轴和报告哈希。由使用者运行测试并确认 GitHub Pages 子路径、移动端布局和下载。最后更新 O1/O2 导航与项目 README。
