package com.seekcustomer.app.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Audiotrack
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.TrendingUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.*
import com.seekcustomer.app.ui.screens.*

private data class BottomItem(
    val route: String,
    val label: String,
    val icon: ImageVector
)

private val bottomItems = listOf(
    BottomItem("home", "首页", Icons.Filled.Home),
    BottomItem("douyin", "抖音", Icons.Filled.Audiotrack),
    BottomItem("xhs", "小红书", Icons.Filled.TrendingUp),
    BottomItem("operations", "运营", Icons.Filled.Menu),
    BottomItem("profile", "我的", Icons.Filled.Person),
)

/** 主 tab 路由，这些页面不显示返回按钮 */
private val topLevelRoutes = setOf("home", "douyin", "xhs", "operations", "profile")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(onLogout: () -> Unit) {
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route

    // 非主 tab 页面（二级页面）显示返回按钮
    val showBackButton = currentRoute != null && currentRoute !in topLevelRoutes

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    var title by remember { mutableStateOf("奇宓AI平台") }
                    LaunchedEffect(currentRoute) {
                        title = when (currentRoute) {
                            "home" -> "奇宓AI平台 · 首页"
                            "douyin" -> "抖音运营"
                            "xhs" -> "小红书运营"
                            "operations" -> "运营中心"
                            "profile" -> "我的"
                            "videos" -> "抖音视频"
                            "publish_douyin" -> "抖音发布"
                            "xhs_posts" -> "小红书笔记"
                            "publish_xhs" -> "小红书发布"
                            "keywords" -> "关键词管理"
                            "templates" -> "评论模板"
                            "tasks" -> "自动任务"
                            "aicreate" -> "AI 创作"
                            "publish" -> "发布中心"
                            "logs" -> "操作日志"
                            "settings" -> "设置"
                            "gen_image" -> "生成图片"
                            "gen_video" -> "生成视频"
                            else -> "奇宓AI平台"
                        }
                    }
                    Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                },
                navigationIcon = {
                    if (showBackButton) {
                        IconButton(onClick = { navController.navigateUp() }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                        }
                    }
                }
            )
        },
        bottomBar = {
            val currentDestination = backStackEntry?.destination

            NavigationBar(
                containerColor = MaterialTheme.colorScheme.surface,
                tonalElevation = 3.dp
            ) {
                bottomItems.forEach { item ->
                    val selected = currentDestination?.hierarchy?.any { it.route == item.route } == true
                    NavigationBarItem(
                        selected = selected,
                        onClick = {
                            navController.navigate(item.route) {
                                popUpTo(navController.graph.findStartDestination().id) {
                                    saveState = true
                                }
                                launchSingleTop = true
                                restoreState = true
                            }
                        },
                        icon = {
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(12.dp))
                                    .then(
                                        if (selected) Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
                                        else Modifier.padding(0.dp)
                                    )
                            ) {
                                Icon(item.icon, contentDescription = item.label)
                            }
                        },
                        label = { Text(item.label) }
                    )
                }
            }
        }
    ) { padding ->
        NavHost(
            navController = navController,
            startDestination = "home",
            modifier = Modifier.padding(padding)
        ) {
            composable("home") {
                HomeScreen(
                    onOpenVideos = { navController.navigate("videos") },
                    onOpenXhsPosts = { navController.navigate("xhs_posts") },
                    onOpenPublish = { navController.navigate("publish") },
                    onOpenAICreate = { navController.navigate("aicreate") },
                    onOpenKeywords = { navController.navigate("keywords") },
                    onOpenTemplates = { navController.navigate("templates") },
                    onOpenTasks = { navController.navigate("tasks") },
                    onOpenLogs = { navController.navigate("logs") }
                )
            }
            composable("douyin") { DouyinHomeScreen(onOpenVideos = { navController.navigate("videos") }, onOpenPublish = { navController.navigate("publish_douyin") }) }
            composable("xhs") { XhsHomeScreen(onOpenPosts = { navController.navigate("xhs_posts") }, onOpenPublish = { navController.navigate("publish_xhs") }) }
            composable("operations") {
                OperationsScreen(
                    onOpenKeywords = { navController.navigate("keywords") },
                    onOpenTemplates = { navController.navigate("templates") },
                    onOpenTasks = { navController.navigate("tasks") },
                    onOpenLogs = { navController.navigate("logs") },
                    onOpenGenImage = { navController.navigate("gen_image") },
                    onOpenGenVideo = { navController.navigate("gen_video") }
                )
            }
            composable("profile") { ProfileScreen(onOpenPublish = { navController.navigate("publish") }, onOpenAICreate = { navController.navigate("aicreate") }, onOpenSettings = { navController.navigate("settings") }, onLogout = onLogout) }

            // 二级页面（从主 tab 进入，无底部栏语义但保留顶栏返回）
            composable("videos") { VideosScreen(onPublish = { navController.navigate("publish_douyin") }) }
            composable("publish_douyin") { DouyinPublishScreen() }
            composable("xhs_posts") { XhsPostsScreen(onPublish = { navController.navigate("publish_xhs") }) }
            composable("publish_xhs") { XhsPublishScreen() }
            composable("keywords") { KeywordsScreen() }
            composable("templates") { TemplatesScreen() }
            composable("tasks") { TasksScreen() }
            composable("aicreate") { AICreateScreen() }
            composable("publish") { PublishCenterScreen() }
            composable("logs") { LogsScreen() }
            composable("settings") { SettingsScreen() }
            composable("gen_image") { GenImageScreen() }
            composable("gen_video") { GenVideoScreen() }
        }
    }
}
