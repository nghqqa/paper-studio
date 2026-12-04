# 研稿个人自托管指南

适用于公开版 Paper Studio v1.4.10。先在本机建好管理员账号、编译第一篇论文，再按需要启用 Word、AI 或公网访问。应用容器自带 TeX Live、Pandoc 和 SQLite，账号、论文源码、已保存的 Word 原稿和编译产物都在挂载到 `/data` 的应用数据卷里。

## 准备

安装 Git 和带 Compose 的 Docker。Windows 使用 Docker Desktop 的 Linux 容器模式。用 `docker version` 确认能看到 Server，再运行 `docker compose version`。v1.4.10 公开应用镜像提供 `linux/amd64`；本指南在 x86-64 的 Windows Docker Desktop 上验证。Apple Silicon 和 ARM 服务器没有该版本的原生预构建镜像，amd64 模拟运行的性能及 Word 兼容性尚待验证。

| 需要的功能 | 容器 | 资源与下载 |
| --- | --- | --- |
| 编辑 LaTeX、编译 PDF、管理文献 | `app` | 默认上限 2 GB 内存、2 CPU。首次拉取会下载包含 TeX Live 的应用镜像 |
| 同时在线编辑 Word | 增加 `onlyoffice` | 文档服务另有默认上限 4 GB 内存、2 CPU；另需下载其镜像并等待字体初始化 |
| 使用论文助手 | 复用 `app` | 需要可从容器访问的模型服务、API Key 和模型名 |

### 下载指定版本

```sh
git clone --branch v1.4.10 --depth 1 https://github.com/nghqqa/paper-studio.git
cd paper-studio
```

首次安装时复制根目录的 `.env.example` 为 `.env`，已有实例继续使用自己的 `.env`。在 Bash 或 PowerShell 中选一组命令生成会话密钥。

**Bash**

```bash
cp -n .env.example .env
openssl rand -hex 32
```

**Windows PowerShell**

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$rng.Dispose()
[BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
```

把输出的 64 个十六进制字符填入 `.env` 的 `PAPER_STUDIO_SECRET`。保留这份密钥供重启、升级和恢复使用；`.env` 仅交给实例管理员。

### 会话密钥启动校验（v1.4.10）

> 本节的全部校验**从 v1.4.10 开始生效**。v1.4.9 及更早版本不做这些校验，带着示例密钥也能启动；升级到含本补丁的版本之前，请先完成本节末尾的自查。

启用账号时，应用在**开始提供服务之前**校验账号开关和实际生效的密钥。不合格时容器立即退出、端口不可达，并在日志中给出明确报错（`docker compose logs app`）。应用不会替你生成或替换密钥。

**账号开关**：`PAPER_STUDIO_AUTH`（兼容旧变量名 `PATENT_STUDIO_AUTH`）

- 公开版 Compose（仓库根目录）默认 `on`，此时必须有合格密钥。
- `off` 是显式的单人模式：应用不要求登录，也不需要密钥，能访问到该地址的人拥有全部权限（包括管理功能）。只适合绑定在本机回环地址的可信环境。
- 只接受 `on` / `off`（不区分大小写）。`yes`、`true`、`1` 这类写法，以及带引号的纯空白（`PAPER_STUDIO_AUTH="   "`），以前会被当成关闭，实例会在无人察觉的情况下不要求登录；现在启动直接报错。

**密钥解析规则**。仓库根目录的 Compose 会将新旧变量都传给应用。沿用旧密钥时，请保留 `PATENT_STUDIO_SECRET` 原值，并清空或删除新示例中的 `PAPER_STUDIO_SECRET` 占位行。

| `.env` 中的情况 | 结果 |
| --- | --- |
| 只填了合格的 `PAPER_STUDIO_SECRET` | 启动 |
| 只填了合格的 `PATENT_STUDIO_SECRET`（现有部署） | 启动。密钥原值不变，已登录用户不受影响 |
| `PAPER_STUDIO_SECRET` 留空或没写，旧变量合格 | 启动。空值等于未设置，回退旧变量 |
| 两个变量都有值 | **以 `PAPER_STUDIO_SECRET` 为准**。即使旧变量合格，新变量不合格也会启动失败 |
| 生效值为空或纯空白 | 启动失败 |
| 生效值少于 32 个字符 | 启动失败 |
| 生效值仍是占位值（以 `change-me` / `replace-with` / `your-` / `example` 开头，不区分大小写） | 启动失败 |

两处容易混淆的细节：

- Compose 会把 `.env` 里**未加引号**的纯空白裁成空串，等于「未设置」，会回退旧变量；写成 `"   "` 的带引号空白会原样传入，按「纯空白」拒绝。新变量是空白而旧变量合格时，报错会提示「留空即回退」。
- 密钥按环境变量的原值使用，不做去空白、去引号处理，所以现有合格密钥签发的会话一直有效。

报错信息会指出要修改的是哪个变量，并给出随机密钥的生成方法，不会打印密钥原文。Docker Compose 与直接启动后端两条路径都会校验。

**升级前自查**。使用目标版本的 Compose 文件和镜像标签，在当前实例运行期间执行以下命令。校验结果只显示变量名及需要修正的问题。

```sh
# 公开版（仓库根目录）。自查命令运行的是 .env 中 PAPER_STUDIO_IMAGE 指向的镜像，
# 该镜像需要含本补丁才有这些校验（v1.4.9 镜像里没有）。
# 能打印「账号配置检查通过」即可启动；不合格时会把启动时的同一条报错原样打印出来。
docker compose pull app
docker compose run --rm --no-deps --entrypoint python app -c "from app import config; config.validate_auth_mode(); config.validate_auth_secret(); print('账号配置检查通过')"
```

账号开启时，自查通过说明当前密钥可以沿用。升级时请保留其原值，以保持已有会话。

**更换旧密钥后需要重新登录。** 会话 Cookie 由该密钥签名，密钥一变，所有已登录用户的会话立即失效，需要重新登录。数据不受影响。

如果曾经直接复制 `.env.example` 而没有替换占位值，实例此前是带着示例密钥对外提供服务的。这种情况下所有会话都不可信：请生成新密钥，并让每位成员修改密码。

## 本机 LaTeX

在 `.env` 中**修改已有行**。下面的端口绑定使第一次注册仅对本机开放。这里显式指定浏览器地址，是因为 `PAPER_PORT` 同时含有监听地址和端口。

```dotenv
PAPER_STUDIO_IMAGE=ghcr.io/nghqqa/paper-studio:1.4.10
PAPER_PORT=127.0.0.1:8000
PAPER_STUDIO_PUBLIC_ORIGIN=http://127.0.0.1:8000
```

```sh
docker compose config -q
docker compose pull app
docker compose up -d app
docker compose ps
```

等 `app` 显示 `healthy`。在浏览器打开 [健康检查](http://127.0.0.1:8000/api/health)，应看到 `{"ok":true}`。然后打开 [本机研稿](http://127.0.0.1:8000)，注册自己的邮箱。**首个注册账号自动成为管理员**。仅供自己使用时，在管理后台的「注册策略」选择「关闭自助注册」并保存。

单人自用且不需要登录时，在 `.env` 中显式设置 `PAPER_STUDIO_AUTH=off`：应用不要求登录，也不需要会话密钥，能访问到该地址的人拥有全部权限，因此只适合绑定在本机回环地址的可信环境。规则见[会话密钥启动校验](#会话密钥启动校验v1410)。

第一次验收可以新建 LaTeX 项目，选择 IEEE 模板，编译后下载 PDF。运行 `docker compose restart app`，等服务就绪后重新打开项目，应仍能看到原稿和 PDF。部署在远程服务器时，可先在自己的电脑执行 `ssh -L 18000:127.0.0.1:8000 用户名@服务器`，通过 `http://127.0.0.1:18000` 完成首次注册。

## 本机或局域网 Word

再生成一份独立随机密钥，取消 `.env` 中 `ONLYOFFICE_JWT_SECRET` 前的注释并填入新值。保留会话密钥。取消 `COMPOSE_PROFILES=word` 前的注释，后续日常命令会同时管理两个服务。本机双模配置如下。

```dotenv
COMPOSE_PROFILES=word
ONLYOFFICE_BIND=127.0.0.1
ONLYOFFICE_PORT=9980
PAPER_STUDIO_ONLYOFFICE_URL=http://127.0.0.1:9980
PAPER_STUDIO_ONLYOFFICE_PUBLIC_URL=http://app:8000
```

```sh
docker compose up -d
docker compose ps -a
```

`onlyoffice-config-check` 显示 `Exited (0)` 表示密钥检查成功。等 `app` 和 `onlyoffice` 均显示 `healthy`。打开 [Word 服务健康检查](http://127.0.0.1:9980/healthcheck)，应返回 `true`；再查看 [应用就绪状态](http://127.0.0.1:8000/api/meta)，确认 `word_editor_ready` 为 `true`。在研稿中新建 Word 项目，输入一句话，保存，关闭并重新打开，确认正文仍在。

**同一局域网的其他电脑也要访问**时，在已建好管理员账号后，把下例的 `192.168.1.50` 换成部署主机的实际局域网 IP，再运行 `docker compose up -d`。允许可信局域网访问这两个端口，作者用 `http://192.168.1.50:8000` 打开研稿。

```dotenv
PAPER_PORT=192.168.1.50:8000
PAPER_STUDIO_PUBLIC_ORIGIN=http://192.168.1.50:8000
ONLYOFFICE_BIND=192.168.1.50
PAPER_STUDIO_ONLYOFFICE_URL=http://192.168.1.50:9980
```

浏览器需要访问上面两个外部地址。Compose 网络内，应用通过 `http://onlyoffice` 访问文档服务，文档服务通过 `http://app:8000` 获取和回传文件。期刊用到的授权字体可放到 `./fonts` 后重启 `onlyoffice`。更多编辑与保存操作见 [Word 指南](word-editor.md)。

### Word 就绪探测与三个地址

Word 涉及三条独立的网络路径，配置项各管一条，不要混用：

| 配置项 | 谁访问谁 | Compose 内网部署应填 |
| --- | --- | --- |
| `PAPER_STUDIO_ONLYOFFICE_URL` | 作者**浏览器** → 文档服务（编辑器页面、插件、静态资源） | 作者实际能打开的地址，如 `http://127.0.0.1:9980` 或 `https://域名/ds` |
| `PAPER_STUDIO_ONLYOFFICE_INTERNAL_URL` | 研稿**应用容器** → 文档服务（就绪探测、强制保存、PDF 转换） | `http://onlyoffice` |
| `PAPER_STUDIO_ONLYOFFICE_PUBLIC_URL` | 文档服务 → 研稿（读取 DOCX、回传保存回调） | `http://app:8000` |

公开版通过 `.env` 中的 `PAPER_STUDIO_ONLYOFFICE_INTERNAL_URL` 配置探测地址。排查时请在应用容器内验证实际生效的地址。

#### 按应用实际配置的地址排查

先让应用自己报出生效的内部探测地址，再用同一个地址在应用容器里探测。两条命令都不涉及密钥：

```sh
# 1) 应用容器实际生效的内部探测地址
docker compose exec -T app python -c "from app import config; print(config.ONLYOFFICE_INTERNAL_URL)"
# 2) 用这个地址在应用容器内探测，同时看状态码与耗时
ADDR=$(docker compose exec -T app python -c "from app import config; print(config.ONLYOFFICE_INTERNAL_URL)")
docker compose exec -T app curl -s -m 5 -o /dev/null -w '%{http_code} %{time_total}s\n' "$ADDR/healthcheck"   # 期望 200，且耗时明显小于 1.5 秒
```

第 2 步不是 200，或耗时接近 1.5 秒，研稿的探测就会失败（持续超过 30 秒宽限期后报告未就绪），即使文档服务自己的 `/healthcheck` 在别处返回 `true`。接下来按部署形态分别处理。

#### 情形一：研稿与文档服务在同一 Docker 网络

根目录的 Compose 启用 `word` profile 后，两个服务在同一个网络里，用服务名互相访问。

- 内部探测地址默认是 `http://onlyoffice`。应用容器使用这个地址即可直连文档服务。
- 回传地址填应用的服务名：`http://app:8000`。

确认双向互通（同样用应用实际配置的回传地址）：

```sh
CALLBACK=$(docker compose exec -T app python -c "from app import config; print(config.ONLYOFFICE_PUBLIC_URL)")
docker compose exec -T onlyoffice curl -s -m 5 -o /dev/null -w '%{http_code}\n' "$CALLBACK/api/health"   # 期望 200
```

两条都符合预期，说明应用能到达文档服务、文档服务也能回传应用，内网地址可以放心使用。任一条不通时先排查网络：两个容器是否在同一个网络（`docker network inspect <项目名>_default`）、服务名是否被改过、是否被拆到了两个 Compose 项目（不同项目默认不共享网络）。不要改用公网地址绕过——那只是把问题推迟到编辑保存回传的时候。

#### 情形二：文档服务独立部署

文档服务在另一台主机、另一个 Compose 项目，或使用托管服务时，它不在应用所在的 Docker 网络里，服务名 `onlyoffice` 解析不到。

- 内部探测地址必须填**应用容器能访问到**的地址：宿主机 IP、`host.docker.internal`（Docker Desktop 自带；Linux 上需要在 Compose 里为应用加 `extra_hosts: ["host.docker.internal:host-gateway"]`），或独立主机的域名 / IP。`127.0.0.1` 和 `localhost` 在容器里指的是应用容器自己，不是宿主机，不能用于这种部署。
- 回传地址（`..._ONLYOFFICE_PUBLIC_URL`）必须填**文档服务那一侧能访问到**的研稿地址，不能再写 `http://app:8000`。验证要在文档服务所在的主机上执行：`curl -s -m 5 -o /dev/null -w '%{http_code}\n' <研稿地址>/api/health`，期望 `200`。
- 跨主机链路要用上面第 2 步实测耗时，稳定明显小于 1.5 秒才可以采用。本版本不提供放宽探测超时的选项。
- 在 `.env` 设置 `PAPER_STUDIO_ONLYOFFICE_INTERNAL_URL` 和 `PAPER_STUDIO_ONLYOFFICE_PUBLIC_URL`，然后运行 `docker compose up -d app` 使新地址生效。

应用这一侧和文档服务那一侧都验证通过之后，才采用该探测地址。

#### 就绪结论与缓存规则

`/api/meta` 中的 `word_editor_ready` 与 `word_editor_health.status` 出自同一次判断：`word_editor_ready` 为 `true` 当且仅当 `status` 为 `ok`。结论来自一个带宽限的缓存，偶发的单次超时不会立刻禁用 Word：

- 探测成功后 10 秒内直接复用结论，不重复探测。
- 最近一次探测成功之后的 30 秒是宽限期：期内探测失败**仍报告可用**，并每 3 秒复核一次。宽限期只从真实成功的时刻起算，命中缓存或等待并发探测都不会把它延长。
- 持续失败超过这 30 秒才如实报告未就绪；服务恢复后自动恢复，无需重启应用。
- 多个页面同时请求时共享同一次探测，每个请求最多等待 2 秒，不会向文档服务放大请求。
- 首次启动尚无结论时先报告未就绪，界面显示「检查中」；首次探测完成后自动更新，不需要刷新。

新建项目窗口的表现与之对应：Word 已配置但暂时离线时提示「正在自动重试，可先使用 LaTeX」，并每 3 秒重查，恢复后自动重新启用；期间用户主动选了 LaTeX，恢复后仍停留在 LaTeX。Word 可用时窗口每 30 秒复核一次，服务在窗口打开期间掉线也会转为上述提示。只有确实未配置或未开启时，才提示管理员配置 `ONLYOFFICE_JWT_SECRET`。

#### 诊断字段

`/api/meta` 的 `word_editor_health` 给出探测耗时、失败类别与缓存状态，不含地址和密钥：

```json
{"status": "ok", "checked_ms": 8, "error": null, "consecutive_failures": 0, "age_s": 0.0, "grace": false}
```

- `status`：`ok` 可用；`down` 不可用；`unknown` 尚无结论；`unconfigured` 未配置（密钥缺失、仍是占位值或地址无效）；`disabled` 未开启 Word 编辑。
- `error`：`timeout`（超过 1.5 秒）、`connect`（连不上）、`http_<状态码>`（如 `http_503`，文档服务尚未就绪）、`bad_body`（返回 200 但正文不是 `true`）。
- `grace`：`true` 表示当前「可用」结论来自宽限期内对最近一次成功的沿用，下一次复核可能转为不可用。

容器日志在结论翻转时打印一行 `word_health probe outcome=…`（`first_ok` / `grace` / `confirmed` / `first_fail` / `expired` / `recovered`），持续故障期间不会重复刷屏。`docker compose logs app | grep word_health` 可以直接看到偶发未就绪的时间点和失败类型。

## 公网单域名 HTTPS

先按本机步骤注册管理员并设置注册策略。准备自己的域名，将 DNS 指向服务器，保证所配置的 IPv4/IPv6 均可达，并允许 TCP 80、443 入站供 Caddy 申请证书。示例需要服务器的这两个端口可用。已有反代时可参考[反代配置](../deploy/reverse-proxy/)。

在上述 Word 配置基础上修改以下值，把三处 `paper.example.org` 换成自己的域名。基础编排会发布应用和 Word 端口，下面的两个回环绑定让 8000、9980 仅能在服务器本机直连。外部用户统一走 Caddy。

```dotenv
SITE_ADDRESS=paper.example.org
PAPER_STUDIO_PUBLIC_ORIGIN=https://paper.example.org
PAPER_STUDIO_ONLYOFFICE_URL=https://paper.example.org/ds
PAPER_STUDIO_COOKIE_SECURE=on
PAPER_PORT=127.0.0.1:8000
ONLYOFFICE_BIND=127.0.0.1
```

```sh
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile word up -d
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile word ps
```

核对端口列表中 8000 和 9980 绑定在 `127.0.0.1`。从外网访问自己的 `https://域名/api/health` 和 `https://域名/ds/healthcheck`，再通过 HTTPS 登录、打开 Word 文档、保存并重开。此模式后续整栈启动、停止及升级都要带上这两个 `-f` 参数。公开发布包已验证本地 HTTP 单入口下的 Word 编辑与保存；公网证书签发取决于实际域名、DNS 和端口连通性。

## 配置个人 AI 和可选登录

登录后打开「账户 → AI 接入」，填写服务商提供的 OpenAI 兼容接口地址、自己的 API Key 和准确的交互模型名，点击保存。地址可以是主机根地址、带 `/v1` 的地址或代理前缀。后端容器须能访问它。在测试稿中选一句非敏感文字，让论文助手润色，查看流式回复和待采纳提案即可验证。调用使用所填账号的模型额度。

如果机构需要 OIDC，v1.4.10 基础 Compose 只向容器传入显式列出的配置。先在 `.env` 填写示例中的 OIDC 参数；在根目录创建 `compose.oidc.yml`，让这些变量进入应用容器：

```yaml
services:
  app:
    environment:
      PAPER_STUDIO_OIDC_ISSUER: ${PAPER_STUDIO_OIDC_ISSUER:?set issuer}
      PAPER_STUDIO_OIDC_CLIENT_ID: ${PAPER_STUDIO_OIDC_CLIENT_ID:?set client ID}
      PAPER_STUDIO_OIDC_CLIENT_SECRET: ${PAPER_STUDIO_OIDC_CLIENT_SECRET:?set client secret}
      PAPER_STUDIO_OIDC_REDIRECT_URI: ${PAPER_STUDIO_OIDC_REDIRECT_URI:?set callback URL}
      PAPER_STUDIO_OIDC_LABEL: ${PAPER_STUDIO_OIDC_LABEL:-SSO}
      PAPER_STUDIO_OIDC_AUTO_PROVISION: ${PAPER_STUDIO_OIDC_AUTO_PROVISION:-on}
```

使用公网单域名时，应用 OIDC 配置的完整命令为：

```sh
docker compose -f docker-compose.yml -f docker-compose.proxy.yml -f compose.oidc.yml --profile word up -d
```

其它部署按实际情况选择编排文件，保留基础编排和 OIDC 覆盖。回调地址须与身份提供方登记的 `https://你的域名/api/auth/oidc/callback` 完全一致。重建后打开 `/api/auth/oidc/config` 查看 `enabled`，再用实际机构账号测试登录。

## 备份、恢复和升级

**备份整站**。在仓库根目录操作。先让所有作者保存并关闭 Word，等编译和导出完成。选一个全新的私有目录，下面使用相邻的 `../paper-backup-01`。每次备份换一个目录名。示例复制 `.env` 和基础编排。使用代理、OIDC 或自有字体时，一并把对应的编排文件、Caddyfile 和授权字体复制到备份目录。这些文件和备份应另存到其他磁盘或受控存储。Linux 上可先执行 `umask 077`。

```sh
mkdir ../paper-backup-01
cp .env ../paper-backup-01/settings.env
cp docker-compose.yml ../paper-backup-01/
docker compose stop app
```

用 `docker compose ps -a` 确认 `app` 已停止，再运行归档并恢复服务：

```sh
docker compose run --rm -T --no-deps --user 0:0 -v ../paper-backup-01:/backup --entrypoint sh app -ec 'umask 077; test ! -e /backup/data.tar.gz; tar -czf /backup/data.tmp -C /data .; gzip -t /backup/data.tmp; mv /backup/data.tmp /backup/data.tar.gz'
docker compose start app
```

这条命令通过同一 Compose 项目的 `app` 服务挂载实际数据卷，避免猜测卷名。确认归档命令退出码为 0，再检查站点恢复健康。归档失败也要执行最后一行恢复服务，重新选目录备份。归档可能包含个人或机构模型凭据，转存或传输时请限制访问。Linux 主机上归档默认仅 root 可读，可由管理员转存。归档包含数据库和全部已落盘的论文；代理证书和 ONLYOFFICE 的服务卷由各自服务管理。有自定义证书或文档服务配置时另行备份。

**恢复到独立实例**。继续在原仓库根目录操作，先复制本次备份的配置：

```sh
cp ../paper-backup-01/settings.env ../paper-backup-01/restore.env
```

编辑 `../paper-backup-01/restore.env`，保留原会话密钥并使用备份时的确切镜像版本。设置 `PAPER_PORT=127.0.0.1:18000`、`PAPER_STUDIO_PUBLIC_ORIGIN=http://127.0.0.1:18000` 和 `PAPER_STUDIO_COOKIE_SECURE=off`，注释掉 `COMPOSE_PROFILES`。把 `../paper-backup-01/restore.env` 当作密钥文件保管，勿提交 Git。选一个从未用过的 Compose 项目名，示例为 `paper-restore-01`。以下操作只向这个项目的新卷解包：

```sh
docker compose -p paper-restore-01 --env-file ../paper-backup-01/restore.env -f docker-compose.yml run --rm -T --no-deps --user 0:0 -v ../paper-backup-01:/backup:ro --entrypoint sh app -ec 'test -z "$(find /data -mindepth 1 ! -type d -print -quit)"; gzip -t /backup/data.tar.gz; tar -xzf /backup/data.tar.gz -C /data'
```

解包返回成功后启动恢复实例：

```sh
docker compose -p paper-restore-01 --env-file ../paper-backup-01/restore.env -f docker-compose.yml up -d app
```

打开 [恢复实例](http://127.0.0.1:18000)，用原账号登录，打开原论文并下载已有 PDF，核对内容。也要验证 Word 时，为恢复实例配置独立回环端口（如 19980）、对应的浏览器地址和原 Word JWT，再为同一恢复项目启用 `word`。演练结束可用相同的 `-p`、`--env-file` 和 `-f` 参数执行 `stop`。

**升级与回退**。记下当前 Git 标签、`PAPER_STUDIO_IMAGE` 和使用的编排文件，先完成上述备份。获取目标发布标签的配置，对照新版本 `.env.example` 合入新增项，把 `.env` 中的应用镜像固定到目标版本。使用原项目名和原有编排文件执行 `docker compose pull app`、`docker compose up -d`，按首次验收步骤重新检查。若新版改变了数据格式，使用升级前的镜像、配置和备份在新卷恢复，验证后再切换入口。`docker compose down -v` 会删除该项目的数据卷，日常重启或升级使用 `restart` 或 `up -d`。

## 常见启动问题

| 现象 | 先检查 |
| --- | --- |
| 端口已被占用 | 修改 `.env` 中的宿主端口，并同步修改对应的浏览器地址。例如本机 8000 改为 18000 时，`PAPER_PORT=127.0.0.1:18000` 和 `PAPER_STUDIO_PUBLIC_ORIGIN=http://127.0.0.1:18000` 要一起改 |
| Docker 拉取失败 | 确认 Docker 在运行、网络能访问 GHCR；Word 镜像来自 Docker Hub。若要自行构建，下面有本地镜像用法 |
| 能打开研稿，Word 仍灰色 | 查看 `docker compose ps -a` 和 `docker compose logs --tail=50 onlyoffice-config-check onlyoffice`。先看密钥检查退出码，再看文档服务健康检查 |
| 新建窗口里 Word 显示「暂不可用」或「检查中」 | 打开 `/api/meta` 看 `word_editor_health`：`error=timeout` 多为内部探测地址走了公网、网络太慢，或文档服务已停止（Docker Desktop 上停止的容器表现为超时而不是拒连）；`error=connect` 多为文档服务未启动或地址不可达。Word 已配置但暂时离线时，窗口提示「正在自动重试」并每 3 秒重查，恢复后自动重新启用，无需刷新；期间可先创建 LaTeX 论文。提示「尚未配置」时核对 `ONLYOFFICE_JWT_SECRET` 和服务地址。若提示「未开启」，请设置 `PAPER_STUDIO_WORD_EDITOR=on` 并执行 `docker compose up -d app`。详见 [Word 就绪探测与三个地址](#word-就绪探测与三个地址) |
| 文档服务 `/healthcheck` 是 `true`，研稿却报未就绪 | 探测走的是应用容器配置的内部地址，超时 1.5 秒。按[按应用实际配置的地址排查](#按应用实际配置的地址排查)取出该地址并在应用容器里探测，确认状态码 200 且耗时明显小于 1.5 秒 |
| 应用启动即退出，日志出现「启动失败」 | 「已启用账号」：会话密钥为空、纯空白、少于 32 个字符或仍是占位值；「账号开关取值无效」：`PAPER_STUDIO_AUTH`（或旧变量名）不是 `on` / `off`。按[会话密钥启动校验](#会话密钥启动校验v1410)修正后，再 `docker compose up -d` |
| 本机能打开 Word，另一台电脑打不开 | 在作者电脑打开所填 Word 地址的 `/healthcheck`；核对浏览器地址、绑定的网卡、防火墙以及 HTTP/HTTPS 是否一致 |
| 重启后像新安装 | 核对 Compose 项目名和 `app` 挂载到 `/data` 的卷。保留已有卷，找回原项目名和配置后启动 |

**从源码构建**。先在 `.env` 将 `PAPER_STUDIO_IMAGE` 改为本地名称，如 `paper-studio:local-v1.4.10`，在对应版本的仓库根目录执行 `docker compose build app`，再执行 `docker compose up -d --no-build --pull never app`。构建可用的源参数为 `APT_MIRROR`、`PYPI_MIRROR`、`NPM_MIRROR`，见[环境变量示例](../.env.example)。
