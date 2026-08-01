# SeekCustomer V2 — API 接口文档

## 1. 概述

- **基础路径**: `http://localhost:3000/api`
- **请求格式**: `application/json`
- **响应格式**: `application/json`
- **通用响应结构**:

```json
{
  "success": true,
  "data": {},
  "message": "操作成功"
}
```

```json
{
  "success": false,
  "error": "错误描述"
}
```

---

## 2. 抖音账号管理

### 2.1 打开登录页面

```
POST /api/auth/login
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| — | — | — | 无参数 |

**响应示例：**
```json
{
  "success": true,
  "message": "请在弹出的浏览器窗口中完成登录"
}
```

### 2.2 查询登录状态

```
GET /api/auth/status
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "logged_in": true,
    "nickname": "用户名",
    "cookies_count": 25
  }
}
```

### 2.3 获取当前页面 URL

```
GET /api/auth/url
```

**响应示例：**
```json
{
  "success": true,
  "data": { "url": "https://www.douyin.com" }
}
```

---

## 3. 关键词管理

### 3.1 获取关键词列表

```
GET /api/keywords
```

**响应示例：**
```json
{
  "success": true,
  "data": [
    { "id": 1, "keyword": "买房", "sort_type": "0", "status": 1, "created_at": "..." },
    { "id": 2, "keyword": "卖房", "sort_type": "0", "status": 1, "created_at": "..." }
  ]
}
```

### 3.2 添加关键词

```
POST /api/keywords
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| keyword | string | 是 | 关键词内容 |
| sort_type | string | 否 | 排序类型（0=综合，1=最多点赞，2=最新发布），默认 0 |

**响应示例：**
```json
{
  "success": true,
  "data": { "id": 3, "keyword": "装修" },
  "message": "关键词已添加"
}
```

> 已存在相同关键词时返回错误提示。

### 3.3 更新关键词

```
PUT /api/keywords/:id
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| keyword | string | 否 | 新关键词 |
| sort_type | string | 否 | 排序类型 |
| status | number | 否 | 状态 (1=启用, 0=停用) |

### 3.4 删除关键词

```
DELETE /api/keywords/:id
```

**响应示例：**
```json
{ "success": true, "message": "关键词已删除" }
```

---

## 4. 视频抓取

### 4.1 触发抓取

```
POST /api/scrape
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| keyword_id | number | 否 | 指定关键词 ID，不传则抓取全部关键词 |

**响应示例：**
```json
{
  "success": true,
  "message": "抓取任务已启动",
  "data": { "keyword_count": 3 }
}
```

> **异步执行**：接口立即返回，抓取在后台运行。

### 4.2 获取视频列表

```
GET /api/videos
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| page | number | 否 | 页码，默认 1 |
| page_size | number | 否 | 每页数量，默认 20 |
| keyword | string | 否 | 按关键词搜索标题 |

**响应示例：**
```json
{
  "success": true,
  "data": {
    "videos": [
      {
        "id": 1,
        "video_id": "7312345678901234567",
        "title": "买房攻略分享",
        "author": "房产达人",
        "like_count": 1234,
        "comment_count": 56,
        "collect_count": 200,
        "cover_url": "https://...",
        "saved_comment_count": 12,
        "created_at": "2025-01-01 12:00:00"
      }
    ],
    "total": 100,
    "page": 1,
    "page_size": 20
  }
}
```

---

## 5. 评论互动

### 5.1 发表评论

```
POST /api/comment
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| video_id | string | 是 | 视频 ID |
| content | string | 是 | 评论内容 |
| template_id | number | 否 | 使用的模板 ID（可选） |

**响应示例：**
```json
{
  "success": true,
  "message": "评论已发送"
}
```

### 5.2 回复评论

```
POST /api/reply
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| video_id | string | 是 | 视频 ID |
| comment_id | string | 是 | 被回复的评论 ID |
| content | string | 是 | 回复内容 |

---

## 6. 评论提取

### 6.1 提取评论

```
POST /api/comments/fetch
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| video_id | string | 是 | 视频 ID |

**响应示例：**
```json
{
  "success": true,
  "message": "评论提取任务已启动",
  "data": { "comment_count": 45 }
}
```

### 6.2 获取评论列表

```
GET /api/comments
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| video_id | string | 否 | 按视频 ID 筛选 |
| page | number | 否 | 页码 |
| page_size | number | 否 | 每页数量 |

**响应示例：**
```json
{
  "success": true,
  "data": {
    "comments": [
      {
        "id": 1,
        "video_id": "7312345678901234567",
        "comment_id": "c_123456",
        "author": "评论用户",
        "content": "这个房子在哪里？",
        "like_count": 10,
        "created_at": "2025-01-01 12:00:00"
      }
    ],
    "total": 45
  }
}
```

---

## 7. 评论模板管理

### 7.1 获取模板列表

```
GET /api/templates
```

**响应示例：**
```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "type": "comment",
      "content": "你的视频很有用，想了解一下具体信息，方便私聊吗？",
      "status": 1
    }
  ]
}
```

### 7.2 创建模板

```
POST /api/templates
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| type | string | 是 | 模板类型: `comment` / `reply` |
| content | string | 是 | 模板内容 |
| status | number | 否 | 状态，默认 1 |

### 7.3 更新模板

```
PUT /api/templates/:id
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| type | string | 否 | 模板类型 |
| content | string | 否 | 模板内容 |
| status | number | 否 | 状态 |

### 7.4 删除模板

```
DELETE /api/templates/:id
```

---

## 8. 自动任务管理

### 8.1 获取任务列表

```
GET /api/tasks
```

**响应示例：**
```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "name": "每日买房关键词抓取",
      "type": "mixed",
      "keyword_ids": "[1, 2, 3]",
      "schedule": "0 9 * * *",
      "template_id": 1,
      "status": 1,
      "max_executions": 0,
      "execution_count": 15,
      "created_at": "2025-01-01 00:00:00"
    }
  ]
}
```

### 8.2 创建任务

```
POST /api/tasks
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| name | string | 是 | 任务名称 |
| type | string | 是 | 类型: `scrape` / `comment` / `mixed` |
| keyword_ids | array | 是 | 关联关键词 ID 列表 |
| schedule | string | 否 | Cron 表达式 |
| template_id | number | 否 | 使用的评论模板 ID |
| max_executions | number | 否 | 最大执行次数，0=无限制 |

**Cron 表达式示例：**
| 表达式 | 含义 |
|--------|------|
| `0 9 * * *` | 每天 9:00 |
| `0 */2 * * *` | 每 2 小时 |
| `0 9 * * 1-5` | 工作日 9:00 |
| `30 8 * * 1` | 每周一 8:30 |

### 8.3 更新任务

```
PUT /api/tasks/:id
```

参数同创建。

### 8.4 删除任务

```
DELETE /api/tasks/:id
```

### 8.5 立即执行任务

```
POST /api/tasks/:id/run
```

**响应示例：**
```json
{
  "success": true,
  "message": "任务已开始执行"
}
```

### 8.6 仅执行抓取

```
POST /api/tasks/:id/scrape
```

与 run 类似，但仅执行抓取不评论。

---

## 9. 执行记录

### 9.1 获取执行记录

```
GET /api/task-executions
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| task_id | number | 否 | 按任务筛选 |
| page | number | 否 | 页码 |
| page_size | number | 否 | 每页数量 |

**响应示例：**
```json
{
  "success": true,
  "data": {
    "executions": [
      {
        "id": 1,
        "task_id": 1,
        "status": "completed",
        "started_at": "2025-01-01 09:00:00",
        "completed_at": "2025-01-01 09:05:30",
        "result": "成功抓取 25 个视频，评论 10 个"
      }
    ],
    "total": 30
  }
}
```

---

## 10. 操作日志

### 10.1 获取日志

```
GET /api/logs
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| type | string | 否 | 按类型筛选 |
| page | number | 否 | 页码 |
| page_size | number | 否 | 每页数量 |

**响应示例：**
```json
{
  "success": true,
  "data": {
    "logs": [
      {
        "id": 1,
        "type": "scrape",
        "target": "买房",
        "content": "搜索关键词'买房'，获取 15 个视频",
        "status": "success",
        "created_at": "2025-01-01 09:01:00"
      }
    ],
    "total": 200
  }
}
```

### 10.2 清空日志

```
DELETE /api/logs
```

**响应示例：**
```json
{ "success": true, "message": "日志已清空" }
```

---

## 11. 统计数据

### 11.1 获取全局统计

```
GET /api/stats
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "accounts": 2,
    "keywords": 15,
    "videos": 320,
    "templates": 5,
    "tasks": 3,
    "active_tasks": 1,
    "last_scrape": "2025-01-15 09:00:00"
  }
}
```

---

## 12. 小红书

### 12.1 登录

```
POST /api/xhs/login
```

无参数。打开浏览器小红书登录页。

### 12.2 登录状态

```
GET /api/xhs/status
```

**响应示例：**
```json
{
  "success": true,
  "data": { "logged_in": true, "nickname": "用户昵称" }
}
```

### 12.3 搜索帖子

```
POST /api/xhs/search
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| keyword | string | 是 | 搜索关键词 |

**响应示例：**
```json
{
  "success": true,
  "data": {
    "posts": [
      {
        "post_id": "6588...",
        "title": "帖子标题",
        "author": "作者",
        "like_count": 500,
        "images": ["url1", "url2"],
        "xsec_token": "ABxxx..."
      }
    ],
    "total": 20
  }
}
```

### 12.4 获取帖子详情

```
POST /api/xhs/detail
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| post_id | string | 是 | 帖子 ID |
| xsec_token | string | 是 | 安全令牌 |

### 12.5 提取评论

```
POST /api/xhs/comments/fetch
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| post_id | string | 是 | 帖子 ID |
| xsec_token | string | 是 | 安全令牌 |

### 12.6 发表评论

```
POST /api/xhs/comment
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| post_id | string | 是 | 帖子 ID |
| xsec_token | string | 是 | 安全令牌 |
| content | string | 是 | 评论内容 |

### 12.7 帖子列表（数据库）

```
GET /api/xhs/posts
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| page | number | 否 | 页码 |
| page_size | number | 否 | 每页数量 |

### 12.8 帖子详情（数据库）

```
GET /api/xhs/post/:id
```

### 12.9 评论列表（数据库）

```
GET /api/xhs/comments
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| post_id | string | 否 | 按帖子筛选 |
| page | number | 否 | 页码 |

---

## 13. 地图商户

### 13.1 百度地图搜索

```
POST /api/map/baidu
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| keyword | string | 是 | 搜索关键词（如"房产中介"） |
| city | string | 否 | 城市名称（如"北京"） |

**响应示例：**
```json
{
  "success": true,
  "message": "已采集 25 条商户信息",
  "data": { "count": 25 }
}
```

### 13.2 高德地图搜索

```
POST /api/map/amap
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| keyword | string | 是 | 搜索关键词 |
| city | string | 否 | 城市名称 |

### 13.3 商户列表

```
GET /api/map/merchants
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| source | string | 否 | 按来源筛选: `baidu` / `amap` |
| wechat_status | string | 否 | 微信验证状态: `verified` / `not_found` / `pending` |
| page | number | 否 | 页码 |
| page_size | number | 否 | 每页数量 |

**响应示例：**
```json
{
  "success": true,
  "data": {
    "merchants": [
      {
        "id": 1,
        "source": "baidu",
        "name": "XX房产中介",
        "address": "北京市朝阳区XX路88号",
        "phone": "138xxxx8888",
        "category": "房产中介",
        "rating": 4.5,
        "lng": 116.123,
        "lat": 39.456,
        "wechat_status": "pending",
        "created_at": "2025-01-01"
      }
    ],
    "total": 100
  }
}
```

### 13.4 删除商户

```
DELETE /api/map/merchants
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| source | string | 是 | 删除指定来源的所有商户 |

---

## 14. AI 创作

### 14.1 保存腾讯云凭证

```
POST /api/gen/credentials
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| secretId | string | 是 | 腾讯云 SecretId |
| secretKey | string | 是 | 腾讯云 SecretKey |
| region | string | 否 | 地域，默认 `ap-guangzhou` |

### 14.2 文生图

```
POST /api/gen/image
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| prompt | string | 是 | 正向提示词 |
| negative_prompt | string | 否 | 反向提示词 |
| resolution | string | 否 | 分辨率，如 `1024:1024`，`768:1024` |
| styles | array | 否 | 风格列表 |

**响应示例：**
```json
{
  "success": true,
  "data": { "taskId": "xxx-xxx-xxx" },
  "message": "任务已提交，正在排队生成"
}
```

### 14.3 视频生成

```
POST /api/gen/video
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| prompt | string | 是 | 视频描述提示词 |
| duration | number | 否 | 视频时长（秒） |

### 14.4 查询生成结果

```
GET /api/gen/result/:taskId
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "status": "completed",
    "result_url": "https://...",
    "created_at": "2025-01-01 12:05:00"
  }
}
```

状态枚举：`pending` / `processing` / `completed` / `failed`

### 14.5 队列状态

```
GET /api/gen/queue
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "queue_length": 2,
    "processing": true,
    "current_task": "xxx-xxx-xxx"
  }
}
```

---

## 15. 微信配置（AI 自动回复）

基于 pyweixin 操作本机微信 PC 客户端，实现指定用户+关键词的 AI 自动回复。

### 15.1 获取自动回复配置

```
GET /api/wechat-auto/config
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "id": 1, "user_id": 1,
    "target_friends": ["@亚"],
    "keywords": [],
    "prompt": "",
    "duration": "10min",
    "chat_only": true,
    "enabled": true,
    "llmConfigured": true
  }
}
```

每个登录账号**最多一条配置**（`ensureSingleConfig` 保证）。

### 15.2 保存自动回复配置

```
POST /api/wechat-auto/config
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| target_friends | array | 否 | 指定监听用户名单 |
| keywords | array | 否 | 触发关键词（空则全部） |
| duration | string | 否 | 监听时长: 5min/10min/30min/1h |
| prompt | string | 否 | AI 提示词 |
| enabled | boolean | 否 | 启用开关 |

### 15.3 启动监听

```
POST /api/wechat-auto/start
```

启动 Python 监听脚本（`wx_auto_listener.py`，pyweixin 操作微信）。前置条件：已开启自动回复、已配置指定用户、LLM 已配置。

### 15.4 停止监听

```
POST /api/wechat-auto/stop
```

### 15.5 监听状态

```
GET /api/wechat-auto/status
```

**响应示例：** `{ "success": true, "running": false, "enabled": true }`

### 15.6 消息记录

```
GET /api/wechat-auto/messages?limit=100
```

**响应示例：**
```json
{ "success": true, "data": [
  { "id": 1, "friend": "@亚", "content": "你好", "reply": "你好呀~", "triggered": 1, "ai_reply": 1, "created_at": "..." }
]}
```

---

## 16. AI 创作发布（发布到抖音）

### 16.1 发布生成视频到抖音

```
POST /api/gen/publish-douyin/:taskId
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| title | string | 是 | 抖音发布标题（前端弹窗录入） |
| desc | string | 否 | 视频描述 |

**流程**：校验任务(video+done) → 找当前用户绑定抖音账号(getMySauAccounts type=3) → 下载视频 → SAU uploadSave → postVideo(type=3) → 写入 generated_posts。

### 16.2 发布中心

```
GET /api/published
```

查看已发布帖子（含抖音/小红书链接）。

---

## 17. 新手引导（Onboarding）— 新增

新手引导采用**对话式交互**，用户像与大模型聊天一样逐步完成行业、地区、客户画像等配置。后台结合行业 Skill 知识库自动推荐关键词、模板和任务。

### 17.1 开始/继续对话

```
POST /api/onboard/chat
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| message | string | 是 | 用户输入的消息 |
| session_id | string | 否 | 会话 ID（首次不传，后续带上） |

**首次请求示例：**
```json
{
  "message": "我是做房产中介的"
}
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "session_id": "sess_abc123",
    "reply": "了解了！房产行业是吗。请问你在哪个城市？想覆盖哪些区域？",
    "step": "ask_location",
    "extracted": {
      "industry": "real_estate"
    },
    "complete": false
  }
}
```

### 17.2 获取引导进度

```
GET /api/onboard/progress
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| session_id | string | 是 | 会话 ID |

**响应示例：**
```json
{
  "success": true,
  "data": {
    "session_id": "sess_abc123",
    "step": "ask_customer_type",
    "steps_completed": ["industry", "location"],
    "steps_remaining": ["customer_type", "confirm"],
    "conversation": [
      { "role": "assistant", "content": "你好！我是你的获客助手..." },
      { "role": "user", "content": "我是做房产中介的" },
      { "role": "assistant", "content": "请问你在哪个城市？" },
      { "role": "user", "content": "广州，天河区和越秀区" }
    ]
  }
}
```

### 17.3 获取推荐配置摘要

引导过程中，前端可以随时展示当前已分析出的配置摘要：

```
GET /api/onboard/snapshot?session_id=sess_abc123
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "industry": "real_estate",
    "industry_label": "房产中介",
    "city": "广州",
    "districts": ["天河区", "越秀区"],
    "customer_types": null,
    "recommended_keywords_preview": ["广州买房", "天河楼盘", "越秀二手房"],
    "recommended_platforms": ["douyin", "xiaohongshu"]
  }
}
```

### 17.4 获取用户画像

引导完成后，可通过此接口获取已保存的用户画像：

```
GET /api/onboard/profile
```

**响应示例：**
```json
{
  "success": true,
  "data": {
    "user_id": "user_001",
    "industry": "real_estate",
    "industry_label": "房产中介",
    "city": "广州",
    "districts": ["天河区", "越秀区"],
    "customer_types": ["buyer", "seller"],
    "generated_keywords": 12,
    "generated_templates": 5,
    "generated_tasks": 1,
    "completed_at": "2025-06-15 10:30:00"
  }
}
```

### 17.5 重置引导

```
POST /api/onboard/reset
```

删除当前引导会话和已生成的配置，重新开始。

### 17.6 跳过引导

```
POST /api/onboard/skip
```

标记用户跳过引导，后续可手动配置。

### 17.7 获取可用行业列表

```
GET /api/onboard/industries
```

**响应示例：**
```json
{
  "success": true,
  "data": [
    { "id": "real_estate", "label": "房产中介", "icon": "house" },
    { "id": "insurance", "label": "保险金融", "icon": "shield" },
    { "id": "auto_sales", "label": "汽车销售", "icon": "car" },
    { "id": "education", "label": "教育培训", "icon": "book" },
    { "id": "local_business", "label": "本地商户", "icon": "shop" },
    { "id": "beauty", "label": "美业健康", "icon": "heart" },
    { "id": "other", "label": "其他行业", "icon": "grid" }
  ]
}
```

### 17.8 LLM 配置管理

```
POST /api/onboard/llm-config
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| provider | string | 是 | `deepseek` / `openai` / `hunyuan` |
| apiKey | string | 是 | LLM API Key |
| baseUrl | string | 否 | 自定义 API 地址 |
| model | string | 否 | 模型名称 |

```
GET /api/onboard/llm-config
```

获取当前 LLM 配置（脱敏显示 API Key）。

---

## 18. 用户模块

### 18.1 注册

```
POST /api/user/register
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| username | string | 是 | 用户名（3-20字符） |
| password | string | 是 | 密码（不少于6位） |
| nickname | string | 否 | 昵称 |
| email | string | 否 | 邮箱 |

**响应示例：**
```json
{
  "success": true,
  "token": "base64_token",
  "user": { "id": 1, "username": "admin", "nickname": "管理员", "role": "user" }
}
```

### 18.2 登录

```
POST /api/user/login
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| username | string | 是 | 用户名 |
| password | string | 是 | 密码 |

**响应示例：**
```json
{
  "success": true,
  "token": "base64_token",
  "user": { "id": 1, "username": "admin", "nickname": "管理员", "role": "admin", "email": "", "last_login": "2026-07-23 19:00:00", "login_count": 10, "created_at": "2026-07-23 12:00:00" }
}
```

### 18.3 退出登录

```
POST /api/user/logout
```

需要 `Authorization` header。

### 18.4 获取当前用户信息

```
GET /api/user/info
```

**响应示例：**
```json
{
  "success": true,
  "user": { "id": 1, "username": "admin", "nickname": "管理员", "role": "admin" },
  "profile": { "industry": "餐饮美食", "location": "北京", "target_audience": "25-35岁白领", "channels": "抖音、小红书" }
}
```

### 18.5 更新用户信息

```
PUT /api/user/info
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| nickname | string | 否 | 新昵称 |
| email | string | 否 | 新邮箱 |
| avatar | string | 否 | 头像 URL |

### 18.6 修改密码

```
PUT /api/user/password
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| old_password | string | 是 | 旧密码 |
| new_password | string | 是 | 新密码（不少于6位） |

### 18.7 获取用户获客配置

```
GET /api/user/profile
```

### 18.8 更新用户获客配置

```
PUT /api/user/profile
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| industry | string | 否 | 行业 |
| location | string | 否 | 地点 |
| target_audience | string | 否 | 目标客群 |
| channels | string | 否 | 获客渠道 |
| budget | string | 否 | 预算 |
| scale | string | 否 | 规模 |
| keywords | string | 否 | 关键词 |

### 18.9 用户列表（管理员）

```
GET /api/user/list?page=1&limit=20&keyword=
```

需要管理员权限。

### 18.10 修改用户状态（管理员）

```
PUT /api/user/status
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| user_id | number | 是 | 用户 ID |
| status | string | 是 | `active` / `disabled` |

### 18.11 删除用户（管理员）

```
DELETE /api/user/remove
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| user_id | number | 是 | 用户 ID |

### 18.12 用户操作日志

```
GET /api/user/logs?page=1&limit=50&user_id=
```

需要管理员权限。不传 `user_id` 返回全部用户日志。

---

## 19. 错误码

| 错误 | 说明 |
|------|------|
| 400 | 请求参数错误 |
| 404 | 资源不存在 |
| 500 | 服务器内部错误 |
| `browser_not_ready` | 浏览器未就绪，请先登录 |
| `not_logged_in` | 未登录，请先扫码登录 |
| `keyword_duplicate` | 关键词已存在 |
| `captcha_detected` | 检测到验证码，等待人工处理 |
| `api_error` | 腾讯云 API 调用失败 |
| `credential_not_found` | 未配置腾讯云 API 凭证 |
| `llm_not_configured` | LLM API Key 未配置，新手引导不可用 |
| `llm_timeout` | LLM 服务响应超时 |
| `onboard_already_completed` | 引导已完成，如需重新配置请先重置 |
