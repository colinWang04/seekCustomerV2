package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.Keyword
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
    var selectedKeyword by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun submitSearch() {
        if (selectedKeyword.isBlank()) return
        loading = true
        error = null
        scope.launch {
            try {
                val resp = RetrofitClient.api().searchDouyinVideos(mapOf("keyword" to selectedKeyword))
                loading = false
                if (resp.success) {
                    showSearchDialog = false
                    selectedKeyword = ""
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
            item { FeatureCard("关键词搜索抓取", "选择关键词，抓取抖音搜索结果到本地", "🔍", onClick = { showSearchDialog = true }) }
            item { FeatureCard("抖音视频列表", "查看本地保存的抖音视频", "🎬", onClick = onOpenVideos) }
            item { FeatureCard("抖音视频发布", "发布 AI 创作中心视频到抖音", "📤", onClick = onOpenPublish) }
        }
    }

    if (showSearchDialog) {
        SearchVideoDialog(
            loading = loading,
            error = error,
            onKeywordChange = { selectedKeyword = it },
            onDismiss = { if (!loading) { showSearchDialog = false; error = null } },
            onSubmit = ::submitSearch
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SearchVideoDialog(
    loading: Boolean,
    error: String?,
    onKeywordChange: (String) -> Unit,
    onDismiss: () -> Unit,
    onSubmit: () -> Unit
) {
    var keywords by remember { mutableStateOf<List<Keyword>>(emptyList()) }
    var selected by remember { mutableStateOf("") }
    var expanded by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    // 加载系统已有关键词
    LaunchedEffect(Unit) {
        scope.launch {
            try {
                val resp = RetrofitClient.api().getKeywords(0)
                if (resp.success) keywords = ApiUtil.parseList<Keyword>(resp)
            } catch (_: Exception) {}
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("关键词搜索抓取") },
        text = {
            Column {
                ExposedDropdownMenuBox(
                    expanded = expanded,
                    onExpandedChange = { if (!loading) expanded = it }
                ) {
                    OutlinedTextField(
                        value = selected,
                        onValueChange = {},
                        readOnly = true,
                        label = { Text("选择关键词") },
                        placeholder = { Text(if (keywords.isEmpty()) "暂无关键词，请先到「关键词管理」添加" else "请选择关键词") },
                        trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
                        singleLine = true,
                        enabled = !loading,
                        modifier = Modifier.fillMaxWidth().menuAnchor()
                    )
                    ExposedDropdownMenu(
                        expanded = expanded,
                        onDismissRequest = { expanded = false }
                    ) {
                        if (keywords.isEmpty()) {
                            DropdownMenuItem(text = { Text("暂无关键词") }, onClick = { expanded = false })
                        } else {
                            keywords.forEach { kw ->
                                DropdownMenuItem(
                                    text = { Text(kw.keyword) },
                                    onClick = {
                                        selected = kw.keyword
                                        onKeywordChange(kw.keyword)
                                        expanded = false
                                    }
                                )
                            }
                        }
                    }
                }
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
                onClick = { onKeywordChange(selected); onSubmit() },
                enabled = selected.isNotBlank() && !loading
            ) { Text(if (loading) "启动中…" else "开始抓取") }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !loading) { Text("取消") } }
    )
}
