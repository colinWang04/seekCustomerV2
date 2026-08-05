package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.ColorPainter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.XhsPost
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun XhsPostsScreen(onPublish: () -> Unit) {
    var posts by remember { mutableStateOf<List<XhsPost>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var page by remember { mutableStateOf(1) }
    var hasMore by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var retryKey by remember { mutableStateOf(0) }
    val scope = rememberCoroutineScope()

    suspend fun reload() {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getXhsPosts(1, 50)
            if (resp.success) {
                posts = ApiUtil.parseList<XhsPost>(resp)
                page = 1
                hasMore = (resp.total ?: 0) > posts.size
            } else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    suspend fun loadMore() {
        if (loadingMore) return
        loadingMore = true
        try {
            val resp = RetrofitClient.api().getXhsPosts(page + 1, 50)
            if (resp.success) {
                val more = ApiUtil.parseList<XhsPost>(resp)
                posts = posts + more
                page++
                hasMore = (resp.total ?: 0) > posts.size
            }
        } catch (_: Exception) {}
        loadingMore = false
    }

    LaunchedEffect(retryKey) { reload() }

    Column(modifier = Modifier.fillMaxSize()) {
        when {
            loading -> LoadingBox(Modifier.weight(1f))
            error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
            posts.isEmpty() -> EmptyBox("暂无小红书笔记，请先在网页版抓取笔记", Modifier.weight(1f))
            else -> LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                items(posts) { post -> XhsPostCard(post, onRefresh = {
                    scope.launch {
                        try { RetrofitClient.api().fetchXhsDetail(mapOf("post_id" to post.postId)) } catch (_: Exception) {}
                        delay(2000)
                        reload()
                    }
                }) }
                if (hasMore) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(8.dp), contentAlignment = Alignment.Center) {
                            OutlinedButton(onClick = { scope.launch { loadMore() } }, enabled = !loadingMore) {
                                Text(if (loadingMore) "加载中..." else "加载更多")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun XhsPostCard(post: XhsPost, onRefresh: () -> Unit) {
    val images = parseJsonList(post.images)
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 3.dp),
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            // 图片预览（横向）
            if (images.isNotEmpty()) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(images.size) { index ->
                        val url = images[index]
                        Box(
                            modifier = Modifier.size(width = 120.dp, height = 90.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant),
                            contentAlignment = Alignment.Center
                        ) {
                            AsyncImage(
                                model = url,
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize(),
                                // 加载失败（签名 URL 过期/403）时显示占位
                                error = ColorPainter(MaterialTheme.colorScheme.surfaceVariant)
                            )
                            Text("🖼️", fontSize = 22.sp)
                        }
                    }
                }
                Spacer(Modifier.height(10.dp))
            }

            Text(post.title ?: "无标题", fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!post.desc.isNullOrBlank()) {
                Spacer(Modifier.height(4.dp))
                Text(post.desc!!, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("作者：${post.author ?: "-"}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                InfoChip("${formatCount(post.likeCount)}", icon = "👍")
                Spacer(Modifier.width(4.dp))
                InfoChip("${formatCount(post.commentCount)}", icon = "💬")
            }
            if (!post.keyword.isNullOrBlank()) {
                Spacer(Modifier.height(6.dp))
                InfoChip("关键词：${post.keyword}", color = MaterialTheme.colorScheme.primary)
            }
            Spacer(Modifier.height(6.dp))
            // 刷新图片（重新抓取，更新已过期的 URL）
            OutlinedButton(
                onClick = onRefresh,
                modifier = Modifier.fillMaxWidth()
            ) { Text("🔄 刷新图片（图片过期时点击）", fontSize = 13.sp) }
        }
    }
}
