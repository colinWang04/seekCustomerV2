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
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.Keyword
import com.seekcustomer.app.model.Video
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.launch

@Composable
fun VideosScreen(onPublish: () -> Unit) {
    var videos by remember { mutableStateOf<List<Video>>(emptyList()) }
    var keywords by remember { mutableStateOf<List<Keyword>>(emptyList()) }
    var selectedKeyword by remember { mutableStateOf<Int?>(null) }
    var loading by remember { mutableStateOf(true) }
    var loadingMore by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var page by remember { mutableStateOf(1) }
    var hasMore by remember { mutableStateOf(false) }
    var retryKey by remember { mutableStateOf(0) }
    val scope = rememberCoroutineScope()

    suspend fun reload() {
        loading = true; error = null
        try {
            val kwResp = RetrofitClient.api().getKeywords(0)
            if (kwResp.success) keywords = ApiUtil.parseList<Keyword>(kwResp)
            val resp = RetrofitClient.api().getVideos(selectedKeyword, 1, 50)
            if (resp.success) {
                videos = ApiUtil.parseList<Video>(resp)
                page = 1
                hasMore = (resp.total ?: 0) > videos.size
            } else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    suspend fun loadMore() {
        if (loadingMore) return
        loadingMore = true
        try {
            val resp = RetrofitClient.api().getVideos(selectedKeyword, page + 1, 50)
            if (resp.success) {
                val more = ApiUtil.parseList<Video>(resp)
                videos = videos + more
                page++
                hasMore = (resp.total ?: 0) > videos.size
            }
        } catch (_: Exception) {}
        loadingMore = false
    }

    LaunchedEffect(selectedKeyword, retryKey) { reload() }

    Column(modifier = Modifier.fillMaxSize()) {
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(vertical = 8.dp)
        ) {
            item {
                FilterChip(
                    selected = selectedKeyword == null,
                    onClick = { selectedKeyword = null },
                    label = { Text("全部") }
                )
            }
            items(keywords) { kw ->
                FilterChip(
                    selected = selectedKeyword == kw.id,
                    onClick = { selectedKeyword = if (selectedKeyword == kw.id) null else kw.id },
                    label = { Text(kw.keyword) }
                )
            }
        }

        when {
            loading -> LoadingBox(Modifier.weight(1f))
            error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
            videos.isEmpty() -> EmptyBox("暂无抖音视频，请先在网页版抓取视频", Modifier.weight(1f))
            else -> LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                items(videos) { video -> VideoCard(video) }
                if (hasMore) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(8.dp), contentAlignment = Alignment.Center) {
                            OutlinedButton(
                                onClick = { scope.launch { loadMore() } },
                                enabled = !loadingMore
                            ) { Text(if (loadingMore) "加载中..." else "加载更多") }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun VideoCard(video: Video) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(modifier = Modifier.padding(12.dp)) {
            Box(
                modifier = Modifier.size(width = 100.dp, height = 60.dp).clip(RoundedCornerShape(8.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant),
                contentAlignment = Alignment.Center
            ) {
                if (!video.coverUrl.isNullOrBlank()) {
                    AsyncImage(
                        model = video.coverUrl,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    Text("🎬", fontSize = 24.sp)
                }
                if (!video.duration.isNullOrBlank()) {
                    Text(
                        video.duration,
                        fontSize = 10.sp,
                        color = Color.White,
                        modifier = Modifier.align(Alignment.BottomEnd).padding(3.dp)
                            .background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(3.dp))
                            .padding(horizontal = 4.dp, vertical = 1.dp)
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    video.title ?: "无标题",
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(4.dp))
                Text("作者：${video.author ?: "-"}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("👍 ${formatCount(video.likeCount)}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("💬 ${formatCount(video.commentCount)}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("收藏 ${formatCount(video.collectCount)}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}
