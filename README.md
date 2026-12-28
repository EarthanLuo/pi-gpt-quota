# pi-gpt-quota

在 [Pi](https://pi.dev/) 输入框下方，用一行显示 ChatGPT 套餐剩余额度、常规重置时间和额外重置预测。不替换原生页脚，不写入对话。

```text
GPT  周剩余 68% ↻ 01/04 09:15  ·  预测 明天 06:30 前 (84%) codex-reset.com
```

*示例数据均为虚构。预测来源 / Forecast data: [codex-reset.com](https://codex-reset.com/).*

## 安装 · Quick start

```sh
pi install git:github.com/EarthanLuo/pi-gpt-quota
```

在已打开的 Pi 中运行 `/reload`。如果尚未登录，运行 `/login openai-codex`，选择同一个 ChatGPT 账号和工作区。输入 `/quota` 查看详情。已使用 Pi 1.12.0 验证，无需额外安装运行时依赖。

**English:** This Pi extension shows the remaining ChatGPT plan quota and its reset time alongside a separate community forecast. The interface is in Chinese. Sign in with `/login openai-codex`, then use `/reload` in a running session. `/quota` refreshes the data and shows details. The forecast service receives no credentials, usage figures or chat content. Forecasts are not guaranteed account resets.

## 如何读这一行

- **剩余 / ↻**：Pi 的 `openai-codex` 登录账号的 ChatGPT 套餐剩余比例及常规重置时间，按系统本地时间显示。仅展示接口实际返回的窗口，例如只有周额度时不补 5h。不是 API 余额、当前对话的上下文余量或单独分配给 Pi 的应用额度。
- **预测**：[codex-reset.com](https://codex-reset.com/) 的全局或新增存储重置预测，不保证你的账号会恢复额度。有明确时间时优先显示时间，「前」表示截止时间。网站识别到明确承诺但未提供时间窗口时，显示 `已承诺 (83%)`。括号内是网站的[承诺信号评分](https://codex-reset.com/forecast-method)，不是模型概率；网站未提供评分时不补。没有可显示的时间或承诺评分时，显示 24h / 48h 模型概率。用 `/quota` 可同时查看两者。支持终端超链接时可点击「预测」。
- **窄窗口**：优先保留个人额度，放不下的内容用 `/quota` 查看。额度不足时仅改变百分比颜色。`—` 表示查询暂不可用，`待更新` 表示原窗口已到期，尚未拿到新数据。

## 账号与刷新

`openai` 和 `openai-codex` 是两份授权，插件不会替你匹配账号或切换模型。切换模型后仍展示 Codex 登录对应的套餐。也可以在终端执行 `pi auth login openai-codex` 完成登录。

`/quota` 请求刷新，查看两个来源的更新时间、预测说明或失败原因。启动后自动查询，个人额度每 3 分钟、对话结束及窗口到期时刷新，预测每 5 分钟及预测时间到达时刷新。请求合并并节流（个人 15 秒、预测 60 秒），遇到限流遵守 `Retry-After`。可选的账号切换插件发出不含账号或凭据的 `pi-gpt-accounts:changed` 事件时，立即清除旧个人额度并用当前登录刷新；预测不受影响。

## 数据与隐私

仅在交互 TUI 运行，`--offline`、RPC、JSON 和打印模式不主动查询。账号授权由 Pi 管理。只读请求：

- `https://chatgpt.com/backend-api/wham/usage`：仅向该固定地址发送 Codex OAuth 授权和账号 ID。该接口可能随服务调整。
- [Data: codex-reset.com](https://codex-reset.com/) 的 [公开预测 API](https://codex-reset.com/api/forecast)：独立匿名 GET，不附带账号、额度、凭据、对话或项目内容。

两个请求都拒绝跟随重定向。插件不持久化凭据、响应或额度，不兑换重置券。一个来源不可用不会影响另一个。提交问题时，请使用虚构数据复现，不要附上凭据、原始响应或未脱敏截图。

## 开发与许可

在源码目录运行 `npm test` 执行离线测试，或用 `pi -e .` 临时加载。测试使用虚构数据，不需要真实账号。

代码采用 [MIT 许可证](LICENSE)。第三方预测数据遵循 [Codex Reset 的使用与署名要求](https://codex-reset.com/developers)。本项目与 OpenAI 及 Codex Reset 无隶属关系。
