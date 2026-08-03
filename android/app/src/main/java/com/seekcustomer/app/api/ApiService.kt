package com.seekcustomer.app.api

import com.seekcustomer.app.data.AuthInterceptor
import com.seekcustomer.app.data.TokenStore
import com.seekcustomer.app.model.ApiResponse
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import retrofit2.http.*

// ============ API 接口定义 ============
interface ApiService {

    // ---------- 用户认证 ----------
    @POST("user/login")
    suspend fun login(@Body body: Map<String, String>): ApiResponse

    @POST("user/logout")
    suspend fun logout(): ApiResponse

    @GET("user/info")
    suspend fun getUserInfo(): ApiResponse

    // ---------- 统计数据 ----------
    @GET("stats")
    suspend fun getStats(): ApiResponse

    // ---------- 关键词管理 ----------
    @GET("keywords")
    suspend fun getKeywords(@Query("limit") limit: Int = 0): ApiResponse

    @POST("keywords")
    suspend fun createKeyword(@Body body: Map<String, String>): ApiResponse

    @PUT("keywords/{id}")
    suspend fun updateKeyword(@Path("id") id: Int, @Body body: Map<String, String>): ApiResponse

    @DELETE("keywords/{id}")
    suspend fun deleteKeyword(@Path("id") id: Int): ApiResponse

    // ---------- 抖音视频 ----------
    @GET("videos")
    suspend fun getVideos(
        @Query("keyword_id") keywordId: Int? = null,
        @Query("page") page: Int = 1,
        @Query("pageSize") pageSize: Int = 20
    ): ApiResponse

    @POST("scrape")
    suspend fun scrape(@Body body: Map<String, Any> = emptyMap()): ApiResponse

    // 关键词搜索抓取抖音视频（后端用 Playwright 抓取，异步执行）
    @POST("douyin/search")
    suspend fun searchDouyinVideos(@Body body: Map<String, String>): ApiResponse

    // ---------- 小红书笔记 ----------
    @GET("xhs/posts")
    suspend fun getXhsPosts(
        @Query("page") page: Int = 1,
        @Query("pageSize") pageSize: Int = 20
    ): ApiResponse

    // 关键词搜索抓取小红书笔记（后端用 Playwright 抓取，异步执行）
    @POST("xhs/search")
    suspend fun searchXhsNotes(@Body body: Map<String, String>): ApiResponse

    // 重新抓取小红书帖子详情（刷新过期的图片 URL）
    @POST("xhs/detail")
    suspend fun fetchXhsDetail(@Body body: Map<String, String>): ApiResponse

    // ---------- 评论/回复模板 ----------
    @GET("templates")
    suspend fun getTemplates(
        @Query("type") type: String? = null,
        @Query("limit") limit: Int = 0
    ): ApiResponse

    @POST("templates")
    suspend fun createTemplate(@Body body: Map<String, String>): ApiResponse

    @PUT("templates/{id}")
    suspend fun updateTemplate(@Path("id") id: Int, @Body body: Map<String, String>): ApiResponse

    @DELETE("templates/{id}")
    suspend fun deleteTemplate(@Path("id") id: Int): ApiResponse

    // ---------- 自动任务 ----------
    @GET("tasks")
    suspend fun getTasks(): ApiResponse

    @POST("tasks")
    suspend fun createTask(@Body body: Map<String, Any>): ApiResponse

    @PUT("tasks/{id}")
    suspend fun updateTask(@Path("id") id: Int, @Body body: Map<String, Any>): ApiResponse

    @DELETE("tasks/{id}")
    suspend fun deleteTask(@Path("id") id: Int): ApiResponse

    @POST("tasks/{id}/run")
    suspend fun runTask(@Path("id") id: Int): ApiResponse

    @POST("tasks/{id}/scrape")
    suspend fun runTaskScrape(@Path("id") id: Int): ApiResponse

    @GET("task-executions")
    suspend fun getTaskExecutions(
        @Query("task_id") taskId: Int? = null,
        @Query("page") page: Int = 1,
        @Query("pageSize") pageSize: Int = 20
    ): ApiResponse

    // ---------- 操作日志 ----------
    @GET("logs")
    suspend fun getLogs(
        @Query("type") type: String? = null,
        @Query("page") page: Int = 1,
        @Query("pageSize") pageSize: Int = 50
    ): ApiResponse

    @DELETE("logs")
    suspend fun clearLogs(): ApiResponse

    // ---------- AI 创作 ----------
    @POST("gen/image")
    suspend fun genImage(@Body body: Map<String, String>): ApiResponse

    @POST("gen/video")
    suspend fun genVideo(@Body body: Map<String, String>): ApiResponse

    @POST("gen/credentials")
    suspend fun saveCredentials(@Body body: Map<String, String>): ApiResponse

    @GET("gen/result/{taskId}")
    suspend fun getGenResult(@Path("taskId") taskId: String): ApiResponse

    @GET("gen/queue")
    suspend fun getGenQueue(): ApiResponse

    @GET("gen/latest-image")
    suspend fun getLatestImage(): ApiResponse

    @POST("gen/post")
    suspend fun genPost(@Body body: Map<String, String>): ApiResponse

    @GET("gen/posts")
    suspend fun getGenPosts(
        @Query("page") page: Int = 1,
        @Query("limit") limit: Int = 20
    ): ApiResponse

    @DELETE("gen/posts/{id}")
    suspend fun deleteGenPost(@Path("id") id: Int): ApiResponse

    // ---------- 发布中心 ----------
    @GET("published")
    suspend fun getPublished(
        @Query("page") page: Int = 1,
        @Query("limit") limit: Int = 20,
        @Query("platform") platform: String? = null
    ): ApiResponse

    // 发布小红书笔记（AI 生成的帖子）
    @POST("gen/publish/{id}")
    suspend fun publishXhs(@Path("id") id: Int): ApiResponse

    // 发布抖音视频（创作中心视频任务）
    @POST("gen/publish-douyin/{taskId}")
    suspend fun publishDouyin(
        @Path("taskId") taskId: String,
        @Body body: Map<String, String> = emptyMap()
    ): ApiResponse
}

// ============ Retrofit 客户端 ============
object RetrofitClient {
    // 默认服务器地址（模拟器用 10.0.2.2 访问本机 localhost）
    const val DEFAULT_BASE_URL = "http://192.168.0.104:3000/api/"

    private val okHttpClient = OkHttpClient.Builder()
        .addInterceptor(AuthInterceptor())
        .connectTimeout(30, java.util.concurrent.TimeUnit.SECONDS)
        .readTimeout(120, java.util.concurrent.TimeUnit.SECONDS)
        .writeTimeout(120, java.util.concurrent.TimeUnit.SECONDS)
        .build()

    /** 动态创建 Retrofit 实例（baseUrl 可配置） */
    fun buildApi(baseUrl: String): ApiService {
        val url = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
        return Retrofit.Builder()
            .baseUrl(url)
            .client(okHttpClient)
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(ApiService::class.java)
    }

    /** 使用内存中的 baseUrl（启动时从 DataStore 加载） */
    fun api(): ApiService =
        buildApi(TokenStore.cachedBaseUrl.ifBlank { DEFAULT_BASE_URL })
}
