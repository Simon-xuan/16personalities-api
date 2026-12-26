# 16Personalities API（非官方，自部署加固版）

把 16Personalities 官网免费测试封装成两个 HTTP 接口：拉全部 60 题、提交答案出结果。

> ⚠️ 非官方项目，与 16Personalities 无任何关联。数据实时抓取自官网，官网改版或风控都可能让它失效。仅供个人自用，请勿公开部署成开放代理，也请勿高频请求官网。

基于 [SwapnilSoni1999/16personalities-api](https://github.com/SwapnilSoni1999/16personalities-api)（MIT）修改。

## 接口

### GET /api/personality/questions

返回全部 60 题，每题含 `id`（题干的 base64url）、`text`、`options`（-3 到 +3）。

```bash
curl http://127.0.0.1:5000/api/personality/questions
```

### POST /api/personality/submit

提交恰好 60 个答案，返回类型与五维数据。

```bash
curl -X POST http://127.0.0.1:5000/api/personality/submit \
  -H "Content-Type: application/json" \
  -d '{"answers":[{"id":"<题目id>","value":3}],"gender":"Other"}'
```

- `value` 必须是 -3 到 +3 的整数：+3 非常同意，0 中立，-3 非常不同意。
- `gender` 取 `Male` / `Female` / `Other`。

## 部署

### Docker（推荐）

```bash
git clone <本仓库地址>
cd 16personalities-api
docker compose up -d --build
curl http://127.0.0.1:5000/api/personality/questions | head -c 300
```

默认只绑 `127.0.0.1:5000`，不占 443/80，公网访问不到。需要对外提供服务时，请在前面加带鉴权的反向代理，不要直接改成 `0.0.0.0` 裸奔。

### 裸机 Node

需要 Node >= 20。

```bash
npm ci --ignore-scripts
npm run build
HOST=127.0.0.1 PORT=5000 npm start
```

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` | `127.0.0.1` | 监听地址。容器内为 `0.0.0.0`，靠 compose 的端口映射限制为本机 |
| `PORT` | `5000` | 监听端口 |
| `CORS_ORIGIN` | 空（关闭） | 需要浏览器前端跨域调用时填单个明确来源 |
| `HTTPS_PROXY` | 空 | 出网代理。Node >= 24 需同时设 `NODE_USE_ENV_PROXY=1` |

## 验证是否可用

提交走容器内的无头 Chromium 真逐题点击（官网会 403 拦截普通 HTTP 客户端提交、也拦浏览器内直接发请求，2026-12 实测；逐题点击流程可过）。一次提交约半分钟，服务内串行排队。内存紧张时可给容器限内存，Chromium 单次峰值约 300–500MB。

一组已知答案可用来对照：按题目顺序提交
`1,0,3,1,2,1,0,-2,-3,-2,-1,3,1,1,-1,-2,-3,3,2,2,0,-2,2,-3,2,3,2,-3,-1,1,-3,-2,0,2,-2,0,-3,1,0,1,1,2,2,-2,2,-1,3,-3,2,-1,-3,0,-3,-2,3,-2,-1,1,2,1`
（性别 Other），官网结果为 **INTP-T**，五维 62% Introverted / 64% Intuitive / 62% Thinking / 65% Prospecting / 58% Turbulent。API 返回一致即部署成功。前提是第一题为 “You regularly make new friends.”，题目顺序变了这组答案就不对应了。

## 相对上游的改动

安全与隐私：

- 删除请求 payload 日志（上游会把完整答案打印到服务器日志），去掉 morgan 请求日志。
- 每次请求独立的官网会话 Cookie，并发提交不会串到别人的结果（上游是全局共享会话）。
- 默认只监听回环地址，CORS 默认关闭，加限流与请求体大小上限。
- 输入校验收紧：恰好 60 题、每题 -3..+3 整数。
- 升级 express 等依赖，避开已知漏洞版本。

适配官网现状（2026-12 实测）：

- 官网旧提交端点 `POST /test-results` 已下线（405），改走 `POST /api/test-results`，提交前先加载测试页取会话与 CSRF，提交完整题目对象。
- HTTP 客户端从 axios 换成 Node 原生 fetch（自管 Cookie），axios 在部分出网代理环境下无法连通；同时移除了 axios、tough-cookie 等依赖。
- 提交改走无头 Chromium（playwright-core + 系统 Chromium）：官网对非浏览器提交返回 403，浏览器内提交可过。
- 去掉前端文档站与整份官网路由表转储，只保留后端实际用到的路由。

## License

MIT，见 [LICENSE](LICENSE)。原始版权归 Swapnil Soni 所有。
