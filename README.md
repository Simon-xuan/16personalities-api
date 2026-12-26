# 16personalities-api

**本项目由Muse AI辅助开发。**

非官方 16Personalities API，自部署版。fork 自 [SwapnilSoni1999/16personalities-api](https://github.com/SwapnilSoni1999/16personalities-api)（MIT），与 16Personalities 无关联。

官网对直接 HTTP 请求返回 403，所以提交走容器内无头 Chromium 逐题点击官网测试页完成。2026-12-26 已用固定答案验证：API 结果与官网一致（INTP-T，五维 62/64/62/65/58）。

## 运行

```bash
git clone https://github.com/Simon-xuan/16personalities-api.git
cd 16personalities-api
docker compose up -d --build
```

只监听 `127.0.0.1:5000`，不对外暴露。提交时 Chromium 吃内存较多（容器上限 1g），小机器建议用完即删：

```bash
docker compose down --rmi all -v
```

## 接口

```bash
# 拿 60 道题
curl http://127.0.0.1:5000/api/personality/questions

# 提交答案：每题 value 为 -3..3 整数（3=非常同意，-3=非常不同意）
curl -X POST http://127.0.0.1:5000/api/personality/submit \
  -H 'Content-Type: application/json' \
  -d '{"answers":[{"id":"<题目id>","value":1}], "gender":"Other"}'
```

（answers 需恰好 60 题。）返回含 `type`（如 `INTP-T`）、`percentages`（五维 trait + 百分比）、`profileUrl`（官网结果页链接）。

## 说明

- 相对上游的安全改动：不记录答案日志、每次请求独立会话、默认只绑本机、CORS 默认关、限流、严格校验 60 题与 -3..3。
- 依赖官网页面结构，官网改版可能失效。
- 环境变量：`HOST`、`PORT`、`CORS_ORIGIN`（可选）、`HTTPS_PROXY`（可选）。
