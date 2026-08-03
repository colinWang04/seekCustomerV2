package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.ui.components.FeatureCard
import kotlinx.coroutines.launch

@Composable
fun DouyinHomeScreen(
    onOpenVideos: () -> Unit,
    onOpenPublish: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }

    var showSearchDialog by remember { mutableStateOf(false) }
    var keyword by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun submitSearch() {
        val kw = keyword.trim()
        if (kw.isEmpty()) return
        loading = true
        error = null
        scope.launch {
            try {
                val resp = RetrofitClient.api().searchDouyinVideos(mapOf("keyword" to kw))
                loading = false
                if (resp.success) {
                    showSearchDialog = false
                    keyword = ""
                    snackbarHostState.showSnackbar(resp.message ?: "已开始抓取，稍后在「抖音视频」中查看结果")
                } else {
                    error = resp.message ?: "抓取启动失败"
                }
            } catch (e: Exception) {
                loading = false
                error = "网络异常：${e.message}"
            }
        }
    }

    Scaffold(snackbarHost = { SnackbarHost(snackbarHostState) }) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Text("抖音运营", style = MaterialTheme.typography.titleLarge)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            "查看本地保存的抖音视频，将 AI 创作中心生成的视频发布到抖音账号。",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 13.sp
                        )
                    }
                }
            }
            item { FeatureCard("关键词搜索抓取", "输入关键词，抓取抖音搜索结果到本地", "🔍", onClick = { showSearchDialog = true }) }
            item { FeatureCard("抖音视频列表", "查看本地保存的抖音视频", "🎬", onClick = onOpenVideos) }
            item { FeatureCard("抖音视频发布", "发布 AI 创作中心视频到抖音", "📤", onClick = onOpenPublish) }
        }
    }

    if (showSearchDialog) {
        SearchVideoDialog(
            loading = loading,
            error = error,
            onKeywordChange = { keyword = it },
            onDismiss = { if (!loading) { showSearchDialog = false; error = null } },
            onSubmit = ::submitSearch
        )
    }
}

@Composable
private fun SearchVideoDialog(
    loading: Boolean,
    error: String?,
    onKeywordChange: (String) -> Unit,
    onDismiss: () -> Unit,
    onSubmit: () -> Unit
) {
    var text by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("关键词搜索抓取") },
        text = {
            Column {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    label = { Text("关键词") },
                    placeholder = { Text("例如：美妆、美食、旅游") },
                    singleLine = true,
                    enabled = !loading
                )
                if (error != null) {
                    Spacer(Modifier.height(8.dp))
                    Text(error, color = MaterialTheme.colorScheme.error, fontSize = 13.sp)
                }
                Spacer(Modifier.height(8.dp))
                Text(
                    "抓取为后台异步执行，可能需处理验证码，请留意浏览器窗口。",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 12.sp
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onKeywordChange(text); onSubmit() },
                enabled = text.isNotBlank() && !loading
            ) { Text(if (loading) "启动中…" else "开始抓取") }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !loading) { Text("取消") } }
    )
}
