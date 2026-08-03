package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.GeneratedPost
import com.seekcustomer.app.ui.components.*

@Composable
fun PublishCenterScreen() {
    var posts by remember { mutableStateOf<List<GeneratedPost>>(emptyList()) }
    var filter by remember { mutableStateOf<String?>(null) } // null=全部, douyin, xiaohongshu
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableStateOf(0) }

    suspend fun reload() {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getPublished(1, 100, filter)
            if (resp.success) posts = ApiUtil.parseList<GeneratedPost>(resp)
            else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    LaunchedEffect(filter, retryKey) { reload() }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterChip(selected = filter == null, onClick = { filter = null }, label = { Text("全部") })
            FilterChip(selected = filter == "douyin", onClick = { filter = "douyin" }, label = { Text("抖音") })
            FilterChip(selected = filter == "xiaohongshu", onClick = { filter = "xiaohongshu" }, label = { Text("小红书") })
        }

        when {
            loading -> LoadingBox(Modifier.weight(1f))
            error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
            posts.isEmpty() -> EmptyBox("暂无已发布内容", Modifier.weight(1f))
            else -> LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(posts) { post ->
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Row {
                                Text(
                                    if (post.publishedPlatform == "douyin") "抖音" else "小红书",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier.background(
                                        MaterialTheme.colorScheme.primary.copy(alpha = 0.1f),
                                        androidx.compose.foundation.shape.RoundedCornerShape(4.dp)
                                    ).padding(horizontal = 6.dp, vertical = 2.dp)
                                )
                                Spacer(Modifier.weight(1f))
                                Text(formatTime(post.updatedAt), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Spacer(Modifier.height(8.dp))
                            Text(post.title ?: "无标题", fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.height(4.dp))
                            Text(post.content ?: "", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            if (!post.publishedUrl.isNullOrBlank()) {
                                Spacer(Modifier.height(8.dp))
                                Text("🔗 ${post.publishedUrl}", fontSize = 11.sp, color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
    }
}
