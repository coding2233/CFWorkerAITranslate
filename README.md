# CFWorkerAITranslate

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/JosephusZhou/CFWorkerAITranslate/actions/workflows/ci.yml/badge.svg)](https://github.com/JosephusZhou/CFWorkerAITranslate/actions/workflows/ci.yml)

用 **Cloudflare Workers AI** 免费额度提供 DeepLX / DeepL 兼容的**中英互译**接口，并内置基于 ECDICT 的本地词典（英文查中文 + 中文查英文）。主模型 `@cf/mistralai/mistral-small-3.1-24b-instruct`，兜底模型 `@cf/ibm-granite/granite-4.0-h-micro`，单文件运行时代码、无第三方运行时依赖。

适合这些场景：

- 给 Easydict 等支持「自定义 DeepL 接口」的客户端做后端；
- 需要一个零运维、按天限额的轻量中英翻译 API；
- 单词/短语查词走本地 KV 词典，不消耗 Workers AI 配额；
- 想换模型做实验，但不想自己搭服务。

## 目录结构

```text
.
├── src/index.js                          # Worker 实现（唯一运行时代码）
├── scripts/deploy.mjs                    # 交互式部署脚本（登录/命名/Token/域名/自测）
├── scripts/download-dictionary.mjs       # 下载 ECDICT CSV 到 .dictionary/
├── scripts/build-dictionary-kv.mjs       # 生成正向词典 + 反向中英候选索引 KV 分片
├── scripts/import-dictionary-kv.mjs      # 把词典分片上传到 CACHE KV
├── test/worker.test.js                   # Node 内置 test runner 测试
├── .github/workflows/ci.yml              # GitHub Actions CI
├── wrangler.toml                         # AI binding、变量、可选 KV
├── THIRD_PARTY_NOTICES.md                # ECDICT MIT 许可证声明
├── package.json                          # dev / deploy / check / test / dictionary 脚本
├── README.md
├── AGENTS.md                             # 给后续维护者/AI 的约定与约束
└── LICENSE                               # MIT
```

## 前置条件

- **Node.js 22 或更高**（当前 wrangler 4.x 要求 `node >= 22`）。用 `node -v` 确认；版本过低时先升级 Node。
- 一个 **Cloudflare 账号**（免费计划即可）。
- 账号已启用 **Workers AI**（免费计划默认开启，每日 10,000 Neurons，UTC 00:00 / 北京时间 08:00 重置）。
- 免费额度用尽后接口返回 `429`，不会自动转付费；Free 计划另有 100,000 请求/天限制。
- 能正常访问 Cloudflare API 的网络环境。

## 交互式部署（可选）

不想手动逐步执行时，直接在项目根目录运行：

```bash
npm install
npm run deploy:interactive
```

脚本会依次完成：

1. 检查 Node 版本与项目文件，缺少本地依赖时询问是否执行 `npm install`；
2. 检查 `wrangler` 登录状态，未登录时自动调起 `wrangler login`；
3. 询问是否自定义 Worker 名称，并写入 `wrangler.toml` 的 `name`；
4. 询问 TOKEN 方式：自动生成 48 位随机串、手动输入或暂不设置；
5. 询问是否绑定自定义域名；
6. 执行 `wrangler deploy`（自动带上 `--var BUILD:<git short SHA>` 作为构建标识，工作区有未提交改动时后缀 `-dirty`），写入 `TOKEN` secret，并请求线上接口自测（含 401 校验）。

说明：

- 自定义域名必须已托管在**同一个 Cloudflare 账号**且 Zone 状态为 Active；该主机名不能已有冲突的 A/AAAA/CNAME 记录；
- 名称与域名改动都会写回 `wrangler.toml`：名称改顶部的 `name`，域名写在带脚本注释标记的 `routes` 段内；
- 脚本不包含本地开发（`npm run dev`），也不会把 TOKEN 写入任何文件，部署结束时会再次显示，请自行保存；
- 脚本仅使用 Node.js 内置模块，不新增运行时依赖。

## 从零开始：本地运行与部署

以下命令默认在项目根目录（`package.json` 所在目录）执行，可以直接复制。

### 1. 获取代码

```bash
git clone https://github.com/JosephusZhou/CFWorkerAITranslate.git
cd CFWorkerAITranslate
```

也可以直接在仓库页面下载 ZIP 解压后进入目录。

### 2. 安装依赖

```bash
npm install
```

### 3. 登录 Cloudflare

```bash
npx wrangler login
```

浏览器会弹出授权页，点击允许即可。确认登录状态：

```bash
npx wrangler whoami
```

### 4. 本地跑起来并自测

```bash
npm run dev
```

默认监听 `http://localhost:8787`。**注意**：本地开发也会调用远端 Workers AI，会消耗真实配额；部分环境下这条远端通道整条不可用（见文末「排错」），本地跑不通不代表线上有问题。

另开一个终端测试：

```bash
curl -s http://localhost:8787/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello, world!","target_lang":"ZH"}'
```

期望返回类似 `{"code":200,...,"data":"你好，世界！"}`。

如果本地也想启用鉴权，写一个 `.dev.vars`（已被 `.gitignore` 忽略）：

```bash
echo 'TOKEN=dev-token' > .dev.vars
npm run dev
```

之后本地请求要带 `-H 'Authorization: DeepL-Auth-Key dev-token'`。

### 5. 可选：修改 Worker 名称

打开 `wrangler.toml`，把第一行改成你喜欢的名字：

```toml
name = "my-deeplx"
```

- 名称只能是小写字母、数字和连字符，且在账号内唯一；
- 名称决定免费域名：`https://<name>.<你的子域名>.workers.dev`；
- 不改也可以，默认是 `ai-deeplx`。

同时确认 `workers_dev = true`（默认已开启），否则不会分配 `workers.dev` 地址。

### 6. 首次部署

```bash
npm run deploy
```

想给线上代码打上可辨认的构建标识（`GET /` 的 `build` 字段），用交互式部署会自动注入；手动部署时带上 `--var`：

```bash
npx wrangler deploy --var BUILD:$(git rev-parse --short HEAD)
```

Windows 下 `$(...)` 不适用：直接用 `npm run deploy:interactive`（脚本会自动注入），或先单独执行 `git rev-parse --short HEAD` 取值，再把它原样填进 `npx wrangler deploy --var BUILD:<值>`。

部署成功后终端会打印类似：

```text
https://ai-deeplx.<你的子域名>.workers.dev
```

记下这个地址，后面配置客户端要用。

第一次部署前，账号侧还需要确认：

- Workers AI 在账号中可用（免费计划默认开启，每日 10,000 Neurons）；
- 使用 Llama 等模型前，需在 Cloudflare Dashboard 的 Workers AI 页面同意模型条款；未同意时该模型返回 `403 / 5016`，Worker 会自动改用兜底模型，两个都不可用才对客户端报 `403`。

### 7. 设置访问 Token（强烈建议）

生成一个足够强的随机串：

```bash
openssl rand -hex 24
```

复制输出的 48 位字符串，然后执行：

```bash
npx wrangler secret put TOKEN
```

按提示粘贴刚才的字符串并回车。设置成功后立即生效，**不需要重新部署**。

> 如果提示找不到 Worker，先执行一次 `npm run deploy` 创建 Worker，再回来设置 secret。
>
> 不设置 `TOKEN` 时接口完全公开，任何人都能消耗你的免费配额，公网部署务必设置。
>
> 如需非交互写入：`printf '%s' '<你的 token>' | npx wrangler secret put TOKEN`。

### 8. 验证线上接口

把下面命令里的 `<worker-name>`、`<你的子域名>`、`<TOKEN>` 替换成实际值：

```bash
curl -s "https://<worker-name>.<你的子域名>.workers.dev/translate" \
  -H 'Content-Type: application/json' \
  -H 'Authorization: DeepL-Auth-Key <TOKEN>' \
  -d '{"text":"Hello, world!","target_lang":"ZH"}'
```

成功时返回 `data` 为中文译文。再确认鉴权生效：

```bash
curl -s -o /dev/null -w '%{http_code}\n' \
  "https://<worker-name>.<你的子域名>.workers.dev/translate" \
  -H 'Content-Type: application/json' \
  -d '{"text":"hi"}'
```

应输出 `401`。

想确认线上跑的是哪份代码、用的是哪两个模型，请求根路径（不需要 Token）：

```bash
curl -s "https://<worker-name>.<你的子域名>.workers.dev/"
```

```json
{
  "code": 200,
  "message": "AI DeepLX compatible worker",
  "build": "1a2b3c4",
  "model": "@cf/mistralai/mistral-small-3.1-24b-instruct",
  "fallback_model": "@cf/ibm-granite/granite-4.0-h-micro",
  "endpoints": ["/translate", "/v2/translate", "/dictionary"],
  "limits": { "max_total_chars": 1500, "max_items": 30 },
  "languages": ["zh", "en"],
  "dictionary": {
    "enabled": true,
    "forward_prefix": "dictionary:ecdict:v1",
    "reverse_prefix": "dictionary:ecdict-rev:v1"
  }
}
```

- `build` 是部署时注入的 git short SHA；带 `-dirty` 说明部署的是**未提交**的改动（线上代码和那个 commit 并不完全一致）；为 `null` 说明这次部署没注入。
- `model` / `fallback_model` 只回显配置值，**不测试模型可用性**——模型是否已下架要看真实请求的 `410`，或跑 `npx wrangler ai models list` 对照。
- `dictionary.enabled` 只表示是否绑定了 `CACHE` KV；词典数据是否已经导入看 `/dictionary` 的 503 / 404 响应。

### 9. 查看实时日志

```bash
npx wrangler tail
```

排错时在另一个终端发请求，即可看到 Worker 的 `console` 输出与异常。

## 在 Easydict 中配置

1. 打开 Easydict → 设置 → 翻译服务 → DeepL；
2. 「API 地址」填**完整地址**，例如 `https://<worker-name>.<你的子域名>.workers.dev/translate`；
3. 「Auth Key」填第 7 步设置的 `TOKEN` 明文；
4. 不要勾选需要官方向 API 才能用的功能（术语表、formality 等）。

Easydict 会把 API 地址原样作为请求 URL，不会在末尾追加 `/v2/translate` 或 `/translate`，所以不会出现 `/translate/translate`。地址留空时它会请求官方 `api.deepl.com`。

## 支持的接口

| 路径 | 方法 | 请求体 | 响应 |
|---|---|---|---|
| `/translate` | `POST` | JSON（DeepLX 风格） | `{code, id, data, alternatives, source_lang, target_lang, method}` |
| `/translate` | `POST` | 表单（DeepL 官方风格） | `{translations: [{detected_source_language, text}]}` |
| `/v2/translate` | `POST` | JSON 或表单 | `{translations: [{detected_source_language, text}]}` |
| `/dictionary` | `GET` | 查询参数 `q` / `text` | 词典结构化词条（中英双向） |
| `/dictionary` | `POST` | JSON 或表单，字段 `text` / `q` / `word` | 词典结构化词条（中英双向） |
| `/translate` | `GET` | — | 纯文本 `Please use POST method :)` |
| `/` | `GET` | — | 构建标识、模型、限制与词典配置信息 |
| `/v1/translate` | 任意 | — | `501`（未实现） |

- **只支持中英互译**：`source_lang` 缺省 `auto`，`target_lang` 缺省 `en`；接受 `EN` / `EN-*` 与 `ZH` / `ZH-*`（如 `ZH-CN`、`ZH-HANS`、`ZH-HANT`），其他语言返回 `400`。
- `text` 传字符串是单条，传字符串数组是批量（表单里重复 `text` 字段等价于批量）。
- 翻译接口会先尝试本地词典：英文单词/短语查中文、中文词/短语查英文命中时**直接返回词典结果，不调用 AI、不消耗 Neurons、也不受配额熔断影响**；未命中才走 Workers AI。
- `tag_handling` 支持 `html` / `xml`，会把标签替换成占位符保护起来，翻译后还原。
- `Content-Type` 缺失或标错时，会先按 JSON 解析，失败再按表单解析。
- 跨域预检 `OPTIONS` 返回 `204`，响应带 `Access-Control-Allow-*`。

JSON 示例：

```bash
curl -s https://<你的域名>/translate \
  -H 'Content-Type: application/json' \
  -H 'Authorization: DeepL-Auth-Key <你的 TOKEN>' \
  -d '{"text":["Hello, world!","Good morning"],"target_lang":"ZH"}'
```

表单示例（等价于 DeepL 官方 API）：

```bash
curl -s https://<你的域名>/v2/translate \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -H 'Authorization: DeepL-Auth-Key <你的 TOKEN>' \
  --data-urlencode 'text=Hello, world!' \
  --data-urlencode 'target_lang=ZH'
```

## 配置与变量

`wrangler.toml`：

| 名称 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `MODEL` | var | `@cf/mistralai/mistral-small-3.1-24b-instruct` | 主模型，可换成其他 Workers AI 文本模型 |
| `FALLBACK_MODEL` | var | `@cf/ibm-granite/granite-4.0-h-micro` | 兜底模型；主模型上游报错/被停用时改用它，设为 `""` 关闭兜底 |
| `MAX_TOTAL_CHARS` | var | `1500` | 单请求（批量合计）最大 UTF-16 字符数，对齐 DLX |
| `MAX_ITEMS` | var | `30` | 批量最多文本段数 |
| `SEGMENT_CHARS` | var | `1000` | 单段超过该长度时先切分再逐段翻译 |
| `MAX_OUTPUT_TOKENS` | var | `4096` | 输出上限，避免模型默认 256 token 截断长文 |
| `TEMPERATURE` | var | `0.1` | 采样温度 |
| `CONCURRENCY` | var | `2` | 批量时的并发 AI 调用数 |
| `ATTEMPTS_PER_MODEL` | var | `2` | 单条请求时每个模型最多调用几次；批量请求固定压到 1 次 |
| `CACHE_TTL` | var | `86400` | KV 缓存 TTL（秒） |
| `BUILD` | var（部署注入） | 未注入 → `null` | git short SHA，`GET /` 的 `build` 字段；工作区未提交时带 `-dirty` |
| `TOKEN` | secret | 空 | 设置后启用鉴权；为空则不校验（公网部署务必设置） |
| `AI` | AI binding | `[ai]` | 必需，名称必须与代码里的 `env.AI` 一致 |
| `CACHE` | KV binding | 未绑定 | 可选；同一 KV 存放翻译缓存、配额熔断标记与 ECDICT 中英双向词典分片；未绑定时词典不生效，翻译照常走 AI |

`package.json` 脚本：

| 命令 | 作用 |
|---|---|
| `npm run dev` | 本地开发服务器（默认 8787） |
| `npm run deploy` | 部署到 Cloudflare |
| `npm run deploy:interactive` | 交互式部署：登录、命名、Token、可选域名、部署与自测 |
| `npm run check` | 语法自检（`src/index.js` 与 `scripts/*.mjs`） |
| `npm test` | 运行 Node 内置测试（stub AI，不访问 Cloudflare、不消耗配额） |
| `npm run dictionary:download` | 下载 ECDICT CSV 到 `.dictionary/ecdict.csv` |
| `npm run dictionary:build` | 生成正向词典与反向中英索引 KV 批量文件到 `.dictionary/kv/` |
| `npm run dictionary:import:local` | 导入词典分片到本地 wrangler KV |
| `npm run dictionary:import:remote` | 导入词典分片到线上 `CACHE` KV |

## 测试

```bash
npm test
```

测试覆盖 JSON / 表单两种请求体、`/translate` 与 `/v2/translate` 两种响应、HTML 占位符还原、鉴权各形式、400/401/404/405/413/410/429/503 错误语义，以及模型链降级：主模型上游报错重试、`410` 停用直接换兜底、兜底接不住 `AUTO` 时跳过它、`3036` 配额不换模型、混用模型的结果不写缓存。上游返回同时覆盖老的 `{ response }` 与 OpenAI 兼容的 `choices[].message.content` 两种结构。词典部分用内存 KV 测试中英双向查询、词典命中不调用 AI、不受配额熔断影响、`/dictionary` 结构化返回与 404/503/401，以及非中英语言码返回 400。`env.AI` 全部使用 stub，不会发起真实推理。

## 切换模型

改 `wrangler.toml` 的 `MODEL`（主模型）与 `FALLBACK_MODEL`（兜底模型），然后重新部署：

```toml
[vars]
MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct"
FALLBACK_MODEL = "@cf/ibm-granite/granite-4.0-h-micro"
```

```bash
npm run deploy
```

主模型失败时会自动走兜底模型。每个模型默认最多调用两次（`ATTEMPTS_PER_MODEL`），**批量请求压到一次**——重试次数与条数相乘会把一次请求拖成上百次上游调用：

| 失败原因 | 行为 |
|---|---|
| 上游内部错误 / 无码 503、容量不足 | 同一模型先重试一次（批量不重试），仍失败再换兜底模型 |
| 推理超时 | 不重复等待，直接换兜底模型 |
| 模型被停用（`410`）、需要 Paid、未同意条款、按模型限流 | 不重复调用主模型，直接换兜底模型 |
| 正文为空、返回解释性文字、丢占位符 | 用更严格 prompt 重试一次，仍不合格换兜底模型 |
| 当日 Neurons 配额耗尽（`3036`）、请求超长（`3006`） | 不换模型，直接返回 `429` / `413`（换模型也消耗同一份额度） |
| 兜底模型接不住这个请求（如 M2M100 遇到 `source_lang=auto`） | 跳过该模型，绝不把它的 400 当成用户的错 |

两个模型都失败时，对外状态码按"最该动手修的那个"排序：配置类错误（`410` / `403`）优先于偶发 `503`，限流与超时会保留 `429` / `504` 让客户端退避；报文点名的模型与变量（`MODEL` 还是 `FALLBACK_MODEL`）就是真正失败的那个。

模型选择提示：带思考输出的模型（`@cf/google/gemma-4-26b-a4b-it`、`@cf/qwen/qwen3.8-27b`）把思考也算进输出预算，实测短句要 10~28 秒，预算不足时正文会是空的，不适合查词；实测 `mistral-small-3.1-24b-instruct` 约 1.7~3.3 秒、`granite-4.0-h-micro` 约 1.5~2.3 秒。

> Cloudflare 会定期停用旧模型（2026-11-20 一次性停用了 24 个，含 `@cf/qwen/qwen3-30b-a3b-fp8`、`@cf/zai-org/glm-5.3-flash`）。选模型前先确认还在册：`npx wrangler ai models list`；请求已停用的模型会返回 `410 / 5028`。

> M2M100 不支持自动检测，调用时必须显式传 `source_lang`，否则返回 `400`。

## 启用 KV 缓存与内置词典（ECDICT）

同一个 `CACHE` KV 承载三部分数据：翻译精确缓存（`tr:v1:*`）、配额熔断标记（`quota:exhausted:*`）和 ECDICT 中英双向词典（`dictionary:ecdict:v1:*` 正向英文→中文，`dictionary:ecdict-rev:v1:*` 反向中文→英文）。不启用也不影响基本翻译，只是没有缓存也没有词典命中。

```bash
npx wrangler kv namespace create CACHE
```

命令会输出类似：

```toml
[[kv_namespaces]]
binding = "CACHE"
id = "<返回的 namespace id>"
```

把这段内容追加到 `wrangler.toml`（或取消文件末尾注释并填入 id），然后部署：

```bash
npm run deploy
```

### 导入词典数据

词典数据来自 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT，见 `THIRD_PARTY_NOTICES.md`），不提交进仓库，按下面步骤生成并导入：

```bash
npm install
npm run dictionary:download      # 下载 ecdict.csv 到 .dictionary/
npm run dictionary:build         # 生成正向分片 + 中文查英文反向索引到 .dictionary/kv/
npm run dictionary:import:local  # 可选：导入本地 wrangler dev 的 KV
npm run dictionary:import:remote # 导入线上 CACHE KV
```

说明：

- 正向字典沿用 `dictionary:ecdict:v1:shard:<aa>` 分片（700 个字母前缀分片），前 3 项仍为 `[word, phonetic, translation]` 以兼容 tyx2000/translator 的词典格式，后面可选追加英文释义、词形变化、考试标签、Collins / Oxford 评级；旧格式（仅 3 项）词条仍可正常查询；
- 反向索引由 ECDICT 的中文释义自动提取（含常用形容词去「的/地/得」、常见礼貌/问候语别名），按 FNV 哈希分成 1024 个分片 `dictionary:ecdict-rev:v1:shard:0000..1023`，每项保存按词频/考试标签排序后的最多 8 个英文候选；
- 导入脚本先写两个 `ready:false` 元数据，再按顺序写全部分片，最后才写 `9998-forward-metadata.json` / `9999-reverse-metadata.json` 把 `ready` 置为 `true`；中途失败可以 `npm run dictionary:import:remote -- --from=5000-reverse-shards-0003.json` 续传；
- 词典就绪后，`/translate`、`/v2/translate` 的单词/短语命中会跳过 AI 直接返回：英文→中文返回词条释义，中文→英文返回排名第一的英文词；未命中仍回退 AI 翻译，不影响整句翻译；
- `/dictionary` 提供结构化查询（需要 Token，与翻译接口一致）：

```bash
curl -s 'https://<你的域名>/dictionary?q=apple' \
  -H 'Authorization: DeepL-Auth-Key <你的 TOKEN>'

curl -s 'https://<你的域名>/dictionary' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: DeepL-Auth-Key <你的 TOKEN>' \
  -d '{"text":"苹果"}'
```

返回示例：

```json
{
  "code": 200,
  "query": "苹果",
  "direction": "zh-en",
  "source_lang": "ZH",
  "target_lang": "EN",
  "translatedText": "apple",
  "entries": [
    {
      "word": "apple",
      "phonetic": "/'æpl/",
      "translation": "n. 苹果, 家伙\n[医] 苹果",
      "pos": ["n."],
      "definition": "n. fruit with red or yellow or green skin and sweet to tart crisp whitish flesh\nn. native Eurasian tree widely cultivated in many varieties for its firm rounded edible fruits",
      "exchange": "s:apples",
      "forms": { "plural": "apples" },
      "tags": ["zk", "gk"],
      "collins": 3,
      "oxford": 1
    }
  ]
}
```

词条字段说明：

- `translation`：ECDICT 中文释义（保留行首词性缩写与 `[网络]`/`[医]` 等标签）；
- `pos`：从中文释义行首提取的词性缩写数组（如 `n.`、`v.`、`a.`），中文释义没有词性时回退英文释义；
- `definition`：英文释义（ECDICT `definition`，可选）；
- `exchange` / `forms`：ECDICT 词形变化原始串与解析后的常用形式（`past_tense`、`past_participle`、`present_participle`、`third_person_singular`、`plural`、`comparative`、`superlative`，可选）；
- `tags`：ECDICT 考试标签数组（如 `zk`、`gk`、`cet4`、`cet6`、`ielts`、`toefl`、`gre`，可选）；
- `collins` / `oxford`：Collins 1–5 星与 Oxford 收录标记，未收录时省略（可选）。

ECDICT 数据本身不含例句，因此词典接口不返回例句。

反向查询按 ECDICT 中文释义精确匹配（简体中文为主），不做分词或模糊搜索；`/dictionary` 未命中返回 404，KV 未绑定或词典尚未导入完成返回 503。

## 鉴权

设置 `TOKEN` 后，下列任意一种形式都可用：

```http
Authorization: DeepL-Auth-Key <token>
Authorization: Bearer <token>
Authorization: <token>
DeepL-Auth-Key: <token>
X-Auth-Key: <token>
POST /translate?token=<token>
POST /translate?auth_key=<token>
```

鉴权失败统一返回 `401 {"code":401,"message":"Invalid access token"}`。

## 错误语义

HTTP 状态码与响应体 `code` 一致：

| 场景 | HTTP / code | 说明 |
|---|---|---|
| 缺少 `text` / 请求体无法解析 | 400 | `No text provided` / `Invalid JSON payload` |
| `target_lang` 缺失或非法 | 400 | `target_lang is required`；非中英语言返回 `Only Chinese (ZH) and English (EN) are supported` |
| 词典未命中 / 词典未就绪 | 404 / 503 | 仅 `/dictionary`；翻译接口命中才用词典，未命中回退 AI |
| 词典查询缺少 `q`/`text` | 400 | `No text provided` |
| Token 无效 | 401 | `Invalid access token` |
| 方法不允许 | 405 | 响应头带 `Allow` |
| 超过字符数或段数上限 | 413 | 与 DLX 的 1500 字符语义一致 |
| 免费 Neuron 配额用尽 | 429 | 对应 AI `3036`；配置 KV 后会熔断到 UTC 00:00 |
| 上游容量不足 | 429 | 对应 AI `3040`，可重试 |
| 模型需要 Paid / 未同意条款 | 403 | 对应 AI `5035` / `5016` |
| 模型已被 Cloudflare 停用 | 410 | 对应 AI `5028`；报文点名的是真正失败的模型，改它对应的 `MODEL` 或 `FALLBACK_MODEL` |
| 模型输出不合格（主 + 兜底都试过） | 503 | `Translation failed: <原因>`，原因为正文为空 / 丢占位符 / 返回解释性文字 |
| 上游错误（主 + 兜底都失败） | 503 / 504 / 429 | 报链上第一个上游错误；无码时 `Translation failed`，有码时带 `Workers AI error <code>`；链上出现过 `429`/`504` 时保留它，便于客户端退避 |
| 推理超时 | 504 | 对应 AI `3007` / `3008`；不在同一模型上重复等待，先换兜底模型 |

## 已处理的工程问题

- **主模型 + 兜底模型**：主模型上游报错先重试一次（批量不重试），仍失败换 `FALLBACK_MODEL`；`410` 停用 / `5035` 需 Paid / `5016` 未同意条款 / `3007`·`3008` 超时这类"换模型才有救"的错误直接切换，不在同一模型上重复等待。`3036` 配额与 `3006` 超长不换模型。
- **兜底不越权**：兜底模型自身接不住请求（如 M2M100 的 `AUTO` 限制）时直接跳过它，绝不把它的 400 报给用户；报错时配置类（`410`/`403`）优先于偶发 `503`，限流与超时保留 `429`/`504`。
- **两种返回结构都认**：Workers AI 老的 `{ response }` 与现在这些模型用的 OpenAI 兼容结构 `{ choices: [{ message: { content } }] }` 都能取到正文；`reasoning` / `reasoning_content` 不会混进译文。
- **空正文不静默**：模型返回空内容时按失败处理（更严格 prompt 重试一次，仍空则 503），不会再给客户端 `200` + 空译文导致界面无反应。
- **`max_tokens` 含思考预留**：按源文本估算（CJK 1.3 token/字，其他 0.32）算出正文用量，再叠加 `max(512, 源文本估算)` 的思考空间，上限 `MAX_OUTPUT_TOKENS`。带思考输出的模型（Gemma 4、Qwen3.8 等）思考也算输出，预算不足时正文会是空的。
- **reasoning 过滤**：去掉 `<think>…</think>` 等块；Qwen3/GLM 额外追加 `/no_think`；输出像解释性文字时用更严格 prompt 重试一次。
- **HTML/XML 占位符保护**：`tag_handling=html|xml` 时把标签替换为 `⟦n⟧`，翻译后校验并还原；缺失先用更严格 prompt 重试，再换兜底模型，全链试完仍失败才返回 503。整段只有标签、没有可译文字时直接原样返回，不调用模型。
- **超长文本分段**：按段落 → 句子 → 硬切分；硬切分避开占位符，译文按顺序拼回。
- **配额语义**：`3036` 不重试，配置 KV 时写入当天熔断标记，次日 UTC 00:00 自动解除。
- **批量并发可控**：默认 2 路并发，结果顺序与输入一致。

## 已知限制

| 能力 | 现状 |
|---|---|
| `alternatives` | 恒为 `null`（DeepLX 本身也是空值） |
| `detected_source_language` | 只回显请求的 `source_lang`；`auto` 时返回 `"AUTO"`，**不做真实语言检测** |
| `formality` / `glossary` | 未支持，不会假装生效 |
| `/v1/translate` | 未实现，返回 501 |
| 除中英以外的语言 | 不支持；`EN-*` / `ZH-*` 变体可用，其余语言码返回 400 |
| 中文查英文词典 | 基于 ECDICT 中文释义反向索引，按精确词条匹配，不做分词/模糊搜索/整句词典翻译；以简体中文词条为主，词条排序是自动打分结果 |
| 词典例句 | ECDICT 不提供例句，`/dictionary` 只返回释义、词性、音标、词形变化、考试标签与词典评级 |
| 词典 KV 一致性 | KV 为最终一致；重新导入词典后边缘节点可能有短暂缓存延迟；未导入完成时翻译自动回退 AI |
| `tag_handling` | 正则级保护，不解析嵌套/畸形 HTML，也不保护标签内部文本与实体 |
| 流式输出（SSE） | 未实现，只有一次性 JSON |
| 超长文档 | 默认按 DLX 语义返回 413；调高 `MAX_TOTAL_CHARS` 后需自行分段 |
| 多 Key 轮询 / 多账号 | 未实现，免费额度用尽建议升级 Workers Paid |
| 强一致限流 | 未实现；KV 为最终一致，仅用于近似缓存与熔断 |
| 兜底后的译文一致性 | 不保证。同一段文本可能今天来自主模型、某天来自兜底模型，措辞会不同；只有 KV 缓存按实际用到的模型分开存 |
| 模型下架的提前发现 | 不做主动探测（无健康检查、无定时器）。只有请求真的失败时才暴露：主模型挂了会被兜底悄悄救掉（返回 200，没有提示），主兜底都挂了才报 `410`；提前发现靠 `npx wrangler ai models list` 或 `npx wrangler tail` 日志 |

## 停用与删除

### 临时停用 `workers.dev` 域名

Cloudflare Dashboard → Workers & Pages → 选中该 Worker → Settings → Domains & Routes → 关闭 `workers.dev`。代码和配置保留，可随时重新开启。

### 删除 Worker

```bash
npx wrangler delete
```

会按 `wrangler.toml` 的 `name` 删除对应 Worker，并提示确认。也可以直接在 Dashboard 里删除。

删除 Worker 后，`workers.dev` 地址立即失效，绑定的 secret 一并删除。

### 删除 KV namespace

```bash
npx wrangler kv namespace list          # 查看 id
npx wrangler kv namespace delete <namespace id 或名称>
```

### 单独删除 secret

```bash
npx wrangler secret delete TOKEN
```

### 退出本机登录

```bash
npx wrangler logout
```

## 排错

- `AI binding is not configured`：检查 `wrangler.toml` 的 `[ai] binding = "AI"`。
- `403 / 5016`：到 Cloudflare Dashboard 的 Workers AI 页面同意对应模型条款（Worker 会先自动改用兜底模型，两个都不可用才报到这里）。
- `403 / 5035`：该模型需要 Workers Paid；兜底模型也是免费可用的话就不会报出来，真报出来说明两个都需要 Paid，换回免费在册模型。
- `410 / 5028`：报文里点名的模型已被 Cloudflare 停用（例如 `@cf/qwen/qwen3-30b-a3b-fp8` 停在 2026-11-20）；按它点名的变量（`MODEL` 或 `FALLBACK_MODEL`）换成在册模型，`npx wrangler ai models list` 可查，再 `npm run deploy`。
- `503 Translation failed`：上游返回了未收录的错误。日志里的 `[ai-error]` 有原始码，先按码值判断，再考虑换模型。
- `429`：免费额度按 Cloudflare 账号统计，UTC 00:00（北京时间 08:00）重置。
- `1010` 或非浏览器请求被拒：`*.workers.dev` 对部分 UA 有边缘限制，用浏览器 UA 或自定义域名复测。
- 本地 `wrangler dev` 调用慢、或所有模型都约 75 秒后报 `InferenceUpstreamError: internal error` / `Error inside ProxyWorker`：这是远程 binding 通道的问题（换网络/代理有时也没用），与 Worker 代码无关，**不能用它验证模型行为**。改用最靠得住的办法：`npx wrangler deploy --name <一次性探针名>` 把同一份代码部署到边缘（探针不设 `TOKEN` 就能直接 curl），验完 `npx wrangler delete <一次性探针名>`；或者直接 `npm run deploy` 后用 `npx wrangler tail` 看线上日志。
- `npx wrangler` 报 Node 版本过低：升级到 Node.js 22+。
- 想确认线上跑的是哪份代码：`curl https://<你的地址>/` 看 `build`。带 `-dirty` 表示部署的是**未提交**改动；`null` 表示这次部署没注入构建标识。不要用 `wrangler tail` 里的堆栈行号去对仓库行号——wrangler 打包后行号会变，对不上并不说明线上代码不同。

## 许可证

本项目采用 **MIT** 许可证，完整文本见 [LICENSE](LICENSE)。

Copyright (c) 2026 AITranslate contributors
