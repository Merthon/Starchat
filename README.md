# 松语 Songyu

一个可独立部署的好友制私密聊天工具。系统没有公共房间或公开用户目录；每个账号拥有唯一松语号，双方确认好友关系后才能一对一私聊，也可以从好友中创建邀请制群聊。

## 核心功能

- 昵称注册与唯一松语号
- 通过完整松语号精确查找用户
- 好友申请、同意、拒绝、删除与拉黑
- 好友之间的一对一实时私聊
- 从好友中创建邀请制私密群聊
- 被邀请人确认后才加入群聊
- 新成员无法读取加入前的文字、图片和实时消息
- 房主邀请、移除成员和解散群聊；成员可主动退出
- 未读消息、好友申请和群邀请提醒
- 单张不超过 2MB 的 JPEG、PNG、WebP 或 GIF 图片
- 最长 60 秒、最大 2MB 的语音消息，支持 WebM/Opus、MP4/AAC、Ogg、MP3 和 WAV 容器
- 所有消息发送 12 小时后失效，后台每 10 分钟物理清理
- 桌面端与移动端响应式界面、手机软键盘适配

## 技术架构

- React 19 + TypeScript + Vite
- Node.js 标准库 HTTP 服务
- SQLite 持久化账号、好友关系、群成员和临时消息
- Server-Sent Events 实时消息与通知
- HMAC 签名的 HttpOnly 浏览器会话 Cookie（关闭浏览器后失效）

项目不依赖外部数据库、对象存储或第三方账号服务。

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

## 生产部署

建议使用 systemd 运行 `server/index.mjs`，只监听 `127.0.0.1:3010`；Nginx 负责静态文件、TLS 和 `/api/` 反向代理。

```nginx
server {
    listen 443 ssl;
    server_name chat.example.com;
    root /opt/songyu/current/dist;
    index index.html;
    client_max_body_size 3m;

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

## 权限模型

- 陌生人不能创建一对一会话或发送私信。
- 用户搜索仅接受完整松语号，并进行频率限制。
- 群聊不出现在公开列表；群消息、SSE 连接和图片读取均校验当前成员身份。
- 每位群成员记录独立 `joined_at`，消息查询与图片访问同时校验加入时间。
- 成员被移除后，实时连接立即断开，后续请求返回 `403`。
- 私聊图片和语音只允许双方访问；群图片与语音只允许发送时已经入群且当前仍在群内的成员访问。
- 原公共房间接口已关闭。

## 安全与销毁

- 密码使用随机盐与 `scrypt` 哈希保存。
- 会话使用 HttpOnly、SameSite Cookie。
- 写操作检查同源请求。
- 消息长度、图片类型、请求体和发送频率均有限制。
- 图片通过鉴权接口读取并使用 `private, no-store`。
- SQLite 启用 `secure_delete`，清理后截断 WAL。
- 服务端结构化日志不记录消息正文。

> 自动销毁覆盖应用数据库、上传文件和缓存策略。服务器快照、宿主机备份、客户端截图或操作系统级取证不在应用能够绝对保证的范围内，因此仍不建议发送密码、证件等高度敏感信息。

## 项目结构

```text
src/App.tsx          好友、私聊、群聊与实时交互
src/styles.css       桌面端、移动端和软键盘适配
server/index.mjs     账号、权限、SQLite、消息与实时推送
public/og.png        分享预览图
```
