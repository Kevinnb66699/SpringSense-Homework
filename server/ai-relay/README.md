# 免费 AI 转发

应用里没有填自己的 AI Key 时，识别截止时间、预计用时、AI 检查都发到 `https://homework.jiling.chat/ai/v1/chat/completions`，由这个服务换上服务器上的 DeepSeek Key 转给 DeepSeek。同学们装好应用就能用 AI，不用自己配置。（预计用时会带上课程库里老师放在作业文件夹里的文本文件，最多约 4 万字。没有课程库的课程，「作业说明」读的是同学自己的仓库，可能就是答案，应用不会自动把它发过来；AI 检查发送文件前要同学同意。）

- 固定用 `deepseek-flash`；只放行文字消息和 `response_format`、`temperature`、`max_tokens`（限制在 1024–16384 之间：它会先思考，思考也算在里面），不支持流式。一次最多 15 万字、请求体最大 1 MB。
- 额度（北京时间 0 点重置）：
  - 每台电脑的随机编号（应用生成，`Authorization: Bearer ss-<32 位十六进制>`）每天 60 次；
  - 每个 IP 每天 2000 次、每分钟 60 次、200 万 token（编号是应用自己生成的，一个人换着编号刷也只能用掉这些；学校的网络里全班可能是同一个 IP，所以给得宽）；
  - 全站每天 500 万 token。
- 用量按 DeepSeek 返回的实际用量算。正在进行的请求先按「输入字数 + max_tokens」占着额度；结果不明的（超时、连接中途断了、回答读到一半）按这个估计记上，次数不退；DeepSeek 直接报错的、请求根本没发出去的不算用量、退回次数。应用那边断开了也不停掉 DeepSeek 那边，等它算完按实际用量记上。
- 同时最多 16 个请求在等 DeepSeek，加上正在读请求体的最多 32 个；再多就回「用的人太多，请稍后再试」。
- 只记次数和 token 数（`/var/lib/springsense-ai-relay/usage.json`），日志里每个请求一行（时间、状态、IP、设备编号前 6 位、token 数），不记请求内容。
- 不依赖第三方包（Node 20），只监听 `127.0.0.1:8742`，nginx 的 `location /ai/v1/` 转过来。

## 部署

```bash
node scripts/deploy-ai-relay.mjs --set-key   # 第一次：把 .env.local 里的 DEEPSEEK_API_KEY 写到服务器上（以后换 Key 也用它，文件里别的设置保留）
node scripts/deploy-ai-relay.mjs             # 之后改了 relay.mjs 再部署
```

服务器上的文件：`/opt/springsense-ai-relay/relay.mjs`（上一版留在 `relay.mjs.prev`）、`/etc/systemd/system/springsense-ai-relay.service`、`/etc/springsense-ai-relay.env`（只有 root 能读）、`/etc/nginx/snippets/springsense-ai-relay.conf`，以及 springsense-homework 站点配置里的一行 `include snippets/springsense-ai-relay.conf;`。每次部署前把站点配置和片段备份到 `/home/ubuntu/`。新的 relay.mjs 起不来会换回上一版；`nginx -t` 不过会把配置换回去。

## 改额度、换 Key、看用量

在 `/etc/springsense-ai-relay.env` 里加上要改的项（只写数字，不要写 `5,000,000`、`5M`——写错了服务不启动），然后 `sudo systemctl restart springsense-ai-relay`：

```
DEEPSEEK_API_KEY=sk-...
RELAY_DEVICE_DAILY=60
RELAY_IP_DAILY=2000
RELAY_IP_PER_MINUTE=60
RELAY_IP_DAILY_TOKENS=2000000
RELAY_GLOBAL_DAILY_TOKENS=5000000
```

- 今天的用量：`sudo cat /var/lib/springsense-ai-relay/usage.json`
- 日志：`journalctl -u springsense-ai-relay -n 100`
- 停用：`sudo systemctl disable --now springsense-ai-relay`。同学的应用会显示「免费 AI 暂时不能用（502），请稍后再试；也可以在设置里填自己的 DeepSeek Key」。之后再运行部署脚本会重新启用它。
