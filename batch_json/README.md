# AlphaFold Server 批量 JSON 生成器

Offline CLI for creating AlphaFold Server jobs from FASTA files. It supports one-versus-many protein pairs and protein–DNA duplex jobs around promoter motif hits. It does not upload sequences or run predictions.

在仓库根目录运行。需要 Python 3.10 或更新版本，无需安装第三方包。Windows 用 `python`（也可用 `py`），macOS/Linux 可用 `python3`。示例中的 FASTA 均为虚构序列，只用来演示文件格式和命令。

## 蛋白–蛋白

目标 FASTA 必须只有一条蛋白序列，候选 FASTA 可以有多条；每条候选和目标组成一个任务。只接受 20 种标准氨基酸；若末尾有一个翻译终止标记 `*`，它不会进入 JSON。内部终止符和未知残基报错，不会被替换。

```sh
python batch_json/af3_batch.py ppi --target batch_json/examples/target.fasta --partners batch_json/examples/candidates.fasta --out work/ppi_demo
```

## 蛋白–启动子 DNA

启动子 FASTA 可以有多条记录（例如每条 3000 bp，长度不限于 3000 bp）。可重复传入 `--motif`；`TTGACY` 的 `Y` 匹配 `C` 或 `T`。

```sh
python batch_json/af3_batch.py motif --target batch_json/examples/target.fasta --promoters batch_json/examples/promoters.fasta --motif CACGTG --motif TTGACY --window-bp 50 --out work/motif_demo
```

- 同时扫描输入链及其反向互补链，保留重叠命中。同一 motif 在同一坐标双向命中时只产生一个任务，方向记为 `+/-`。
- 默认每个命中截取 50 bp，靠近边界时平移窗口来保持长度。每个任务包含目标蛋白、截取的 DNA 链及其反向互补链；`strand` 仅为 motif 的命中方向，不改变 JSON 中两条链的顺序。
- 同一启动子上若多个命中截取了完全相同的坐标区间，只生成一个任务，但所有命中都保留在清单里。
- 序列中不确定的碱基不当成通配符。若含命中的启动子短于窗口，或窗口内有不确定碱基，则在清单记录原因，不生成该任务。不因序列较短而跳过 motif 筛选。
- 位置以输入 FASTA 记录为准，不是基因组坐标。命中和结构预测不足以证明体内结合、上下游方向或调控效应；未命中也不能排除调控。

## 换成自己的 FASTA

从下面的命令模板替换文件路径，`--motif` 换成你要检索的序列。含空格的路径用引号包住。参数支持相对路径（相对于当前目录）或绝对路径，无需编辑脚本。

```sh
python batch_json/af3_batch.py ppi --target "work/inputs/target.fasta" --partners "work/inputs/candidates.fasta" --prefix ppi_round1 --out work/ppi_round1
python batch_json/af3_batch.py motif --target "work/inputs/target.fasta" --promoters "work/inputs/promoters.fasta" --motif "CACGTG" --motif "TTGACY" --window-bp 50 --prefix motif_round1 --out work/motif_round1
```

## 输出与导入

- `jobs_001.json` 等文件遵循 [AlphaFold Server JSON 格式](https://github.com/google-deepmind/alphafold/blob/main/server/README.md)，不是本地版 `alphafold3` 的原生格式。每个 JSON 默认最多 100 个任务；可用 `--jobs-per-file` 调小。
- `jobs.tsv` 是供核对的清单，不用上传。它关联任务名、JSON 文件及 FASTA ID（标题中第一个由空白分隔的字段）。任务名包含经过清洗和截短的两个 ID 及编号，完整 ID 以清单为准。DNA 命中和窗口均使用 **从 1 开始，包含起点和终点** 的坐标；`matched_sequence` 按输入链方向记录。只统计状态为 `ready` 的**不同任务名**，不要把命中行数当成任务数。
- [AlphaFold Server 每个任务上限为 5000 个 token](https://www.ebi.ac.uk/training/online/courses/alphafold/alphafold-3-and-alphafold-server/alphafold-server-your-gateway-to-alphafold-3/)；这里每个氨基酸或每条 DNA 链上的每个碱基算一个。任一任务超限时，脚本在写输出前报错，不自动截短。motif 模式另有本地 1000 任务上限，以防简并 motif 产生大量任务，可用 `--max-jobs` 调整。
- 在 [AlphaFold Server](https://alphafoldserver.com/) 登录后点击 **Upload JSON**，导入的是草稿，不会自动运行。[EMBL-EBI 导入说明](https://www.ebi.ac.uk/training/online/courses/alphafold/alphafold-3-and-alphafold-server/alphafold-server-your-gateway-to-alphafold-3/advanced-features-of-alphafold-server/)。
- 输出目录必须是新目录，避免覆盖已有结果。没有可生成的任务时，脚本只写清单，不写空 JSON，并返回退出码 1。不同批次要导入同一账号时，建议使用不同的 `--prefix`（例如 `--prefix ppi_round2`），避免 History 中出现重名。
- 命令本身只读写本地文件。导入会把 JSON 内的序列交给 AlphaFold Server；请勿把私有 FASTA 或生成的 JSON/TSV 提交到公开 GitHub。

## 本地测试

```sh
python -m unittest discover -s batch_json -p "test_*.py" -v
```

## 许可证

[MIT](LICENSE) 仅适用于本目录中的批量 JSON 生成器、文档与示例等文件，不改变原 Chrome 扩展的授权。
