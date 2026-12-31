/* ===================== 百度地图变量 ===================== */
let bmap = null;
let workMarker = null, workLabel = null;
let posMarker = null, posLabel = null;
/* v1.1.153：雷达状态必须在地图初始化之前声明——
   之前用 let 写在文件后段，onBMapLoaded 里访问触发 TDZ，整个雷达静默失败 */
var radarSweep = [];
var radarGuides = [];
var radarTimer = null;
var radarAngleDeg = 0;
var radarCenterBd = null;
var radarRadiusM = 200;
/* v1.1.178（P3）：地图交互状态收敛成一台显式状态机，取代 radarPaused / radarZooming 两个裸标志。
   起因：这两个标志是一代一个补丁长出来的，任何一次「忘了复位」都会让整段不更新——
   1.1.172 的 `if (radarPaused) return` 把定位挡在门外，就是这类缺陷的典型。
   四个状态由地图事件单一驱动，其余代码只允许读 mapBusy()，不再各自维护标志。
     idle   静止（含启动完成）
     pan     movestart → moveend（惯性也在这段里：百度的 moveend 要等惯性停下才发）
     zoom    zoomstart → zoomend
     settle  moveend/zoomend 之后的重建窗口（120ms / 12 帧稳定判据）
   ⚠ 位置更新与状态无关：任何状态下都逐帧写。状态只决定「要不要暂停旋转」。 */
var MAP_IDLE = "idle", MAP_PAN = "pan", MAP_ZOOM = "zoom", MAP_SETTLE = "settle";
var mapState = MAP_IDLE;
var mapStateSince = 0;
var mapSettleTimer = null;
function setMapState(s) {
  if (mapState === s) return;
  mapState = s;
  mapStateSince = Date.now();
}
/* 手势进行中（拖/甩/捏合）：只用来暂停旋转动画 */
function mapBusy() { return mapState === MAP_PAN || mapState === MAP_ZOOM; }
var radarGestureHooked = false;
/* v1.1.162：整块扇面 = 单个 Marker（canvas 位图 + setRotation） */
var radarFanMarker = null;      /* v1.1.166 起不再使用，保留以兼容旧引用 */
var radarFanSize = 0;
var layerRpx = 0;                           /* v1.1.172：本轮位图按多大像素半径建的 */
var lastScaleK = 1;                         /* v1.1.172：当前缩放系数，用于手势期间按比例缩放 */
/* v1.1.173：必须区分「拖动」和「缩放」。拖动不改半径，此时任何 scale 补偿都是噪声：
   pointToPixel 的浮点抖动会让 k 每帧偏离 1 一点点，圈就跟着忽大忽小地呼吸。
   v1.1.174：但「只在 zoomstart→zoomend 之间补偿」太脆——这两个事件任一没触发，
   圈就停在旧尺寸，与地图缩放级别对不上（用户看到的就是「与地图缩放不匹配、
   与设定半径不匹配」）。改成直接读 bmap.getZoom()：
   像素半径 ∝ 2^zoom 是墨卡托的硬性质，拖动时 zoom 不变 → 比例恒为 1 → 不写也不抖；
   缩放时 zoom 变 → 比例精确跟着变。**完全不需要任何手势事件。** */
var layerZoom = null;        /* v1.1.174：建模时的地图缩放级别 */
var lastZoomSeen = null;     /* v1.1.174：上一帧看到的级别，用来判「停手」 */
var zoomStableFrames = 0;    /* v1.1.174：级别连续不变的帧数 */
/* v1.1.177：radarViewW/H、radarCalibX/Y 随「自算投影 + 常量校准」一起删除，位置只认 pointToPixel */
var radarRebuildTimer = null;
/* v1.1.166：扇形改为独立 DOM 图层，靠 CSS transform 旋转；v1.1.167 拆成「位移层 + 旋转层」；
   v1.1.168 把围栏圈与工作点也并进来，三者共用一个坐标原点（动态锁） */
var radarOverlayEl = null;
var radarPosEl = null;
var radarScaleEl = null;
var radarRingEl = null;
var radarPinEl = null;
var radarFanEl = null;
/* v1.1.180：围栏圈优先交给地图引擎自己画（BMap.Circle，半径直接写米）。
   理由：DOM 圈挂在地图的位移树里虽然位置对，但它是我们自己的绘制层，高速拖动时
   量到 2~4px 的拖尾（0.1 秒内移动 145px 时实测 3.7/2.7px）；SDK 画圆是用它自己的
   投影在瓦片同一层里出图，不存在晚一帧。
   但设备 WebView 未必渲染矢量覆盖物（BMap.Polygon 在真机上就不出图），所以下面带
   运行时自检：画出来了才隐藏 DOM 圈，画不出来立刻撤掉、退回 DOM 圈，行为与旧版一致。 */
var fenceCircle = null;
var fenceCircleOk = false;
var fenceCircleChecked = false;
/* v1.1.182：引擎画圈**默认关闭**。
   1.1.180 把它打开是为了消掉「DOM 圈相对底图晚一帧」的那 2~4px，
   但代价是把「圈」和「三角/扇面」拆到了两条渲染路径上：
   圈走地图的矢量层（SDK 每帧重画），三角和扇面走 DOM 位移树（父级 transform 带走）。
   两条路径即使只差一帧，拖起来也是「两个东西各走各的」。
   用户要的是「一块整体」——那就必须回到同一棵树，由同一个 transform 搬走。
   需要重新对比时，把这里改成 true 即可，其余代码不用动。 */
var FENCE_ENGINE_CIRCLE = false;
var radarRafId = 0;
var radarFanAngle = 0;
/* v1.1.163：用 IntersectionObserver 判断地图是否在视口，别再每帧读 getBoundingClientRect（会强制同步重排） */
var radarInView = true;
var radarViewHooked = false;
/* v1.1.184：窗口类事件只挂一次（resize / orientationchange / visibilitychange） */
var radarWindowHooked = false;

let rangeCircle = null;
/* v1.1.164：地图是否自动跟随定位。用户一旦拖动地图就置 false，
   否则每次定位回调 panTo 会把视角拽回去（「老是自动归位」）。点 📍 恢复 */
var mapFollowUser = true;
var mapFollowHooked = false;
var dragStartAt = 0;
var lastMapTouch = 0;
let bmapReady = false;

