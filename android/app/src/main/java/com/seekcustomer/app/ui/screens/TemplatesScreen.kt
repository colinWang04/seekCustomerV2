package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.Template
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TemplatesScreen() {
    var templates by remember { mutableStateOf<List<Template>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableStateOf(0) }
    var showAdd by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    suspend fun reload() {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getTemplates(null, 0)
            if (resp.success) templates = ApiUtil.parseList<Template>(resp)
            else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    LaunchedEffect(retryKey) { reload() }

    Scaffold(floatingActionButton = {
        FloatingActionButton(onClick = { showAdd = true }) { Icon(Icons.Filled.Add, "新增模板") }
    }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            when {
                loading -> LoadingBox(Modifier.weight(1f))
                error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
                templates.isEmpty() -> EmptyBox("暂无模板", Modifier.weight(1f))
                else -> LazyColumn(
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(templates) { t ->
                        Card(
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            elevation = CardDefaults.cardElevation(defaultElevation = 3.dp),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(t.name ?: (if (t.type == "reply") "回复模板" else "评论模板"), fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                    InfoChip(if (t.type == "reply") "回复" else "评论", color = MaterialTheme.colorScheme.primary)
                                    Spacer(Modifier.width(4.dp))
                                    IconButton(onClick = {
                                        scope.launch {
                                            try { RetrofitClient.api().deleteTemplate(t.id); templates = templates.filter { it.id != t.id } } catch (_: Exception) {}
                                        }
                                    }) { Icon(Icons.Filled.Delete, "删除", tint = MaterialTheme.colorScheme.error) }
                                }
                                Spacer(Modifier.height(6.dp))
                                Text(t.content, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
    }

    if (showAdd) {
        AddTemplateDialog(
            onDismiss = { showAdd = false },
            onSave = { type, name, content ->
                scope.launch {
                    try {
                        RetrofitClient.api().createTemplate(mapOf("type" to type, "name" to name, "content" to content))
                        showAdd = false
                        reload()
                    } catch (_: Exception) {}
                }
            }
        )
    }
}

@Composable
private fun AddTemplateDialog(
    onDismiss: () -> Unit,
    onSave: (String, String, String) -> Unit
) {
    var type by remember { mutableStateOf("comment") }
    var name by remember { mutableStateOf("") }
    var content by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("新增模板") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                // 类型选择
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = type == "comment", onClick = { type = "comment" }, label = { Text("评论") })
                    FilterChip(selected = type == "reply", onClick = { type = "reply" }, label = { Text("回复") })
                }
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("名称（可选）") }, singleLine = true)
                OutlinedTextField(value = content, onValueChange = { content = it }, label = { Text("内容") }, minLines = 3)
            }
        },
        confirmButton = {
            TextButton(onClick = { if (content.isNotBlank()) onSave(type, name.trim(), content.trim()) }, enabled = content.isNotBlank()) { Text("确定") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } }
    )
}
