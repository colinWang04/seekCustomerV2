package com.seekcustomer.app.ui.screens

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
import kotlinx.coroutines.launch

@Composable
fun XhsPublishScreen() {
    var posts by remember { mutableStateOf<List<GeneratedPost>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableStateOf(0) }
    var publishingId by remember { mutableStateOf<Int?>(null) }
    var resultMsg by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    suspend fun reload() {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getGenPosts(1, 100)
            if (resp.success) {
                posts = ApiUtil.parseList<GeneratedPost>(resp)
            } else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    LaunchedEffect(retryKey) { reload() }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Text("选择 AI 创作的草稿笔记，发布到小红书账号", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
        Spacer(Modifier.height(12.dp))

        resultMsg?.let {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)), modifier = Modifier.fillMaxWidth()) {
                Text(it, modifier = Modifier.padding(12.dp), color = MaterialTheme.colorScheme.primary, fontSize = 13.sp)
            }
            Spacer(Modifier.height(12.dp))
        }

        when {
            loading -> LoadingBox(Modifier.weight(1f))
            error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
            posts.isEmpty() -> EmptyBox("暂无 AI 创作笔记\n请先在「AI 创作」中生成小红书笔记", Modifier.weight(1f))
            else -> LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(posts) { post ->
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Row {
                                Text(post.title ?: "无标题", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                StatusBadge(post.status)
                            }
                            Spacer(Modifier.height(6.dp))
                            Text(post.content ?: "无内容", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.height(10.dp))
                            Button(
                                onClick = {
                                    publishingId = post.id
                                    resultMsg = null
                                    scope.launch {
                                        try {
                                            val resp = RetrofitClient.api().publishXhs(post.id)
                                            resultMsg = resp.message ?: if (resp.success) "发布成功" else "发布失败"
                                            reload()
                                        } catch (e: Exception) {
                                            resultMsg = "发布异常：${e.message}"
                                        }
                                        publishingId = null
                                    }
                                },
                                enabled = publishingId == null && post.status == "draft",
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text(if (publishingId == post.id) "发布中..." else "发布到小红书")
                            }
                        }
                    }
                }
            }
        }
    }
}
