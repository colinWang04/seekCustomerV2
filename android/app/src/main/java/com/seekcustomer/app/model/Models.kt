package com.seekcustomer.app.model

import com.google.gson.annotations.SerializedName

// ============ 通用响应 ============
data class ApiResponse(
    @SerializedName("success") val success: Boolean = false,
    @SerializedName("message") val message: String? = null,
    @SerializedName("token") val token: String? = null,
    @SerializedName("user") val user: User? = null,
    @SerializedName("data") val data: Any? = null,
    @SerializedName("total") val total: Int? = null,
    @SerializedName("page") val page: Int? = null,
    @SerializedName("pageSize") val pageSize: Int? = null,
    @SerializedName("limit") val limit: Int? = null,
    @SerializedName("taskId") val taskId: String? = null,
    @SerializedName("running") val running: Boolean? = null
)

// ============ 用户 ============
data class User(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("username") val username: String = "",
    @SerializedName("nickname") val nickname: String? = null,
    @SerializedName("email") val email: String? = null,
    @SerializedName("avatar") val avatar: String? = null,
    @SerializedName("role") val role: String? = null,
    @SerializedName("last_login") val lastLogin: String? = null,
    @SerializedName("login_count") val loginCount: Int? = null
)

// ============ 抖音视频 ============
data class Video(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("video_id") val videoId: String = "",
    @SerializedName("title") val title: String? = null,
    @SerializedName("description") val description: String? = null,
    @SerializedName("author") val author: String? = null,
    @SerializedName("author_id") val authorId: String? = null,
    @SerializedName("avatar") val avatar: String? = null,
    @SerializedName("cover_url") val coverUrl: String? = null,
    @SerializedName("video_url") val videoUrl: String? = null,
    @SerializedName("like_count") val likeCount: Int = 0,
    @SerializedName("comment_count") val commentCount: Int = 0,
    @SerializedName("share_count") val shareCount: Int = 0,
    @SerializedName("collect_count") val collectCount: Int = 0,
    @SerializedName("duration") val duration: String? = null,
    @SerializedName("saved_comment_count") val savedCommentCount: Int = 0,
    @SerializedName("keyword_id") val keywordId: Int? = null,
    @SerializedName("keyword") val keyword: String? = null
)

// ============ 小红书帖子 ============
data class XhsPost(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("post_id") val postId: String = "",
    @SerializedName("title") val title: String? = null,
    @SerializedName("desc") val desc: String? = null,
    @SerializedName("author") val author: String? = null,
    @SerializedName("author_id") val authorId: String? = null,
    @SerializedName("avatar") val avatar: String? = null,
    @SerializedName("like_count") val likeCount: Int = 0,
    @SerializedName("collect_count") val collectCount: Int = 0,
    @SerializedName("comment_count") val commentCount: Int = 0,
    @SerializedName("share_count") val shareCount: Int = 0,
    @SerializedName("images") val images: String? = null,
    @SerializedName("post_url") val postUrl: String? = null,
    @SerializedName("video_url") val videoUrl: String? = null,
    @SerializedName("keyword") val keyword: String? = null,
    @SerializedName("saved_comment_count") val savedCommentCount: Int = 0
)

// ============ 关键词 ============
data class Keyword(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("keyword") val keyword: String = "",
    @SerializedName("sort_type") val sortType: String? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName("created_at") val createdAt: String? = null
)

// ============ 评论/回复模板 ============
data class Template(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("type") val type: String = "comment",
    @SerializedName("name") val name: String? = null,
    @SerializedName("description") val description: String? = null,
    @SerializedName("content") val content: String = "",
    @SerializedName("status") val status: String? = null,
    @SerializedName("created_at") val createdAt: String? = null
)

// ============ 自动任务 ============
data class Task(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("name") val name: String = "",
    @SerializedName("type") val type: String = "scrape",
    @SerializedName("keyword_ids") val keywordIds: String? = null,
    @SerializedName("template_id") val templateId: Int? = null,
    @SerializedName("schedule") val schedule: String? = null,
    @SerializedName("max_executions") val maxExecutions: Int? = null,
    @SerializedName("interval_minutes") val intervalMinutes: Int? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName("monitor_platform") val monitorPlatform: String? = null,
    @SerializedName("monitor_ids") val monitorIds: String? = null,
    @SerializedName("created_at") val createdAt: String? = null,
    @SerializedName("template_content") val templateContent: String? = null
)

// ============ 任务执行记录 ============
data class TaskExecution(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("task_id") val taskId: Int? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName("started_at") val startedAt: String? = null,
    @SerializedName("completed_at") val completedAt: String? = null,
    @SerializedName("result_message") val resultMessage: String? = null
)

// ============ 操作日志 ============
data class OperationLog(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("type") val type: String? = null,
    @SerializedName("target") val target: String? = null,
    @SerializedName("content") val content: String? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName("message") val message: String? = null,
    @SerializedName("created_at") val createdAt: String? = null
)

// ============ 生成帖子（AI 创作 / 发布中心） ============
data class GeneratedPost(
    @SerializedName("id") val id: Int = 0,
    @SerializedName("keywords") val keywords: String? = null,
    @SerializedName("prompt") val prompt: String? = null,
    @SerializedName("title") val title: String? = null,
    @SerializedName("content") val content: String? = null,
    @SerializedName("hashtags") val hashtags: String? = null,
    @SerializedName("cover_desc") val coverDesc: String? = null,
    @SerializedName("image_url") val imageUrl: String? = null,
    @SerializedName("platform") val platform: String? = null,
    @SerializedName("published_platform") val publishedPlatform: String? = null,
    @SerializedName("published_url") val publishedUrl: String? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName("created_at") val createdAt: String? = null,
    @SerializedName("updated_at") val updatedAt: String? = null
)

// ============ 创作中心任务 ============
data class GenTask(
    @SerializedName("id") val id: String = "",
    @SerializedName("type") val type: String? = null,
    @SerializedName("prompt") val prompt: String? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName("resultUrl") val resultUrl: String? = null,
    @SerializedName("error") val error: String? = null,
    @SerializedName("publishedUrl") val publishedUrl: String? = null
)

// ============ 发布结果 ============
data class PublishResult(
    @SerializedName("success") val success: Boolean = false,
    @SerializedName("message") val message: String = "",
    @SerializedName("running") val running: Boolean? = null,
    @SerializedName("data") val data: Any? = null
)

// ============ 统计数据 ============
data class Stats(
    @SerializedName("totalAccounts") val totalAccounts: Int = 0,
    @SerializedName("totalKeywords") val totalKeywords: Int = 0,
    @SerializedName("totalVideos") val totalVideos: Int = 0,
    @SerializedName("totalXhsPosts") val totalXhsPosts: Int = 0,
    @SerializedName("totalTemplates") val totalTemplates: Int = 0,
    @SerializedName("totalTasks") val totalTasks: Int = 0,
    @SerializedName("activeTasks") val activeTasks: Int = 0,
    @SerializedName("totalLogs") val totalLogs: Int = 0,
    @SerializedName("totalComments") val totalComments: Int = 0,
    @SerializedName("recentLogs") val recentLogs: List<OperationLog>? = null
)
