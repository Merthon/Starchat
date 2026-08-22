# 松语 Songyu

一个可独立部署的实时聊天室。用户可以通过昵称和密码注册账号、选择公共房间、查看在线成员、发起一对一私聊，并实时发送文字或单张图片消息。所有聊天消息会在发送 12 小时后自动销毁，后台每 10 分钟清理一次。

## 技术架构

- React 19 + TypeScript + Vite
- Node.js 标准库 HTTP 服务
- SQLite 持久化账号、房间和聊天记录
- Server-Sent Events 实时消息与在线状态
- HMAC 签名的 HttpOnly 会话 Cookie
- 公共房间与一对一私聊、未读消息提醒
- 12 小时消息有效期与 10 分钟定时清理

项目不依赖外部数据库或第三方账号服务。

## 本地运行

需要 Node.js `>=22.13.0`。

```bash
npm install
npm run build

export SESSION_SECRET="请替换为至少32位的随机字符串"
export DATA_DIR="./data"
npm run server
```

前端开发服务器：

```bash
npm run dev
```

开发时可在 Vite 中配置 `/api` 反向代理，或直接通过生产 Nginx 配置联调。

## 生产部署

前端构建：

```bash
npm run build
```

建议使用 systemd 运行 `server/index.mjs`，只监听 `127.0.0.1:3010`；Nginx 负责静态文件、TLS 和 `/api/` 反向代理。

Nginx 示例：

```nginx
server {
    listen 80;
    server_name chat.example.com;
    root /opt/songyu/current/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:3010;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
```

## 安全设计

- 密码使用随机盐与 `scrypt` 哈希后保存，服务器不存明文密码。
- 会话保存在 HttpOnly、SameSite Cookie 中。
- 写操作检查同源请求。
- 消息长度、昵称长度、请求体大小和发送频率均有限制。
- 图片限制为单张 2MB，仅接受经过文件头验证的 JPEG、PNG、WebP 和 GIF。
- 私聊接口、实时订阅和私聊图片均验证会话参与者身份。
- 文字与图片设置相同的 12 小时到期时间；定时任务删除数据库记录及图片文件。
- 图片通过鉴权接口读取并使用 `private, no-store`，避免代理和浏览器持久缓存。
- SQLite 启用 `secure_delete`，清理后截断 WAL，尽量减少已删除消息在数据库页和日志中的残留。
- 服务仅监听本机地址，公网流量统一经过 Nginx。
- SQLite 使用 WAL 模式，数据目录与代码发布目录分离。

> 自动销毁针对应用数据库、上传文件和缓存策略。服务器快照、宿主机备份、客户端截图或操作系统级取证不在应用能够绝对保证的范围内，因此仍不建议发送密码、证件或其他高度敏感信息。

## 项目结构

```text
src/App.tsx          前端页面、注册登录与实时聊天交互
src/styles.css       响应式视觉样式
server/index.mjs     账号、SQLite、消息与实时推送服务
public/og.png        分享预览图
```
