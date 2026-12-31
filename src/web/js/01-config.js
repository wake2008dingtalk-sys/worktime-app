<script>
/* ===== 百度地图 AK 配置 ===== */
// 请前往 https://lbsyun.baidu.com/apiconsole/key 申请 AK（浏览器端 JS API / 原生地图 SDK），
// 然后把下面 "YOUR_AK_HERE" 替换为你的真实 AK。
const BAIDU_MAP_AK = "iv6XaQG0PkWGA9SPaLtzs9S0pPhPTr7u";
// v109：Place Web API（地点检索/输入提示）需要「服务端」类型 AK——
// 实测现有 AK 为 APP 类型，调 Web 服务返回 240「APP 服务被禁用」。
// v1.1.9 D5：服务端 AK 不应随包分发，请只放在云函数 placeSearch 的环境变量里；
// 客户端直连仅在确有必要时填写「服务端」AK（留空即走云函数）。
const BAIDU_PLACE_AK = "";
</script>

