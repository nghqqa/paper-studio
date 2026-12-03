# 研稿个人自托管指南

适用于公开版 Paper Studio v1.4.9。先在本机建好管理员账号、编译第一篇论文，再按需要启用 Word、AI 或公网访问。应用容器自带 TeX Live、Pandoc 和 SQLite，账号、论文源码、已保存的 Word 原稿和编译产物都在挂载到 `/data` 的应用数据卷里。

## 准备

安装 Git 和带 Compose 的 Docker。Windows 使用 Docker Desktop 的 Linux 容器模式。用 `docker version` 确认能看到 Server，再运行 `docker compose version`。v1.4.9 公开应用镜像提供 `linux/amd64`；本指南在 x86-64 的 Windows Docker Desktop 上验证。Apple Silicon 和 ARM 服务器没有该版本的原生预构建镜像，amd64 模拟运行的性能及 Word 兼容性尚待验证。

| 需要的功能 | 容器 | 资源与下载 |
| --- | --- | --- |
| 编辑 LaTeX、编译 PDF、管理文献 | `app` | 默认上限 2 GB 内存、2 CPU。首次拉取的应用镜像压缩层合计约 606 MB |
| 同时在线编辑 Word | 增加 `onlyoffice` | 文档服务另有默认上限 4 GB 内存、2 CPU；另需下载其镜像并等待字体初始化 |
| 使用论文助手 | 复用 `app` | 需要可从容器访问的模型服务、API Key 和模型名 |

### 下载指定版本

```sh
git clone --branch v1.4.9 --depth 1 https://github.com/nghqqa/paper-studio.git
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

把输出的 64 个十六进制字符填入 `.env` 的 `PAPER_STUDIO_SECRET`。v1.4.9 的启动检查可以接受示例占位值，复制文件后务必替换它。保留这份密钥供重启、升级和恢复使用。`.env` 仅交给实例管理员。

## 本机 LaTeX

在 `.env` 中**修改已有行**。下面的端口绑定使第一次注册仅对本机开放。这里显式指定浏览器地址，是因为 `PAPER_PORT` 同时含有监听地址和端口。

```dotenv
PAPER_STUDIO_IMAGE=ghcr.io/nghqqa/paper-studio:1.4.9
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

如果机构需要 OIDC，v1.4.9 基础 Compose 只向容器传入显式列出的配置。先在 `.env` 填写示例中的 OIDC 参数；在根目录创建 `compose.oidc.yml`，让这些变量进入应用容器：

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
| 本机能打开 Word，另一台电脑打不开 | 在作者电脑打开所填 Word 地址的 `/healthcheck`；核对浏览器地址、绑定的网卡、防火墙以及 HTTP/HTTPS 是否一致 |
| 重启后像新安装 | 核对 Compose 项目名和 `app` 挂载到 `/data` 的卷。保留已有卷，找回原项目名和配置后启动 |

**从源码构建**。先在 `.env` 将 `PAPER_STUDIO_IMAGE` 改为本地名称，如 `paper-studio:local-v1.4.9`，在对应版本的仓库根目录执行 `docker compose build app`，再执行 `docker compose up -d --no-build --pull never app`。构建可用的源参数为 `APT_MIRROR`、`PYPI_MIRROR`、`NPM_MIRROR`，见[环境变量示例](../.env.example)。
