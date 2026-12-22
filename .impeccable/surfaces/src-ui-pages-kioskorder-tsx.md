---
version: 1
slug: "src-ui-pages-kioskorder-tsx"
primary_target: "src/ui/pages/KioskOrder.tsx"
related_targets: ["src/ui/KioskCatalog.tsx","src/ui/pages/Home.tsx","src/App.tsx"]
---

# Doujin POS 单平板交接
已确认的一台平板顾客选完交回摊主，沿用原有视觉身份及刚确认的原型。涉及现有全部前后台页面。Operate。业务沿用真实商品、库存、密码、支付、离线约束。只发布预览。
## Direction contract
THESIS　顾客依订单核对金额，摊主按实物配货。摊主接手后在同一张券上完成收款、找零和交付。
OWN-WORLD　承接项目同人场刊体系，封面大、纸面底、墨色字、玫红主操作，留出按钮触控空间。暖纸和深色使用同一布局。
STORY　摊主按开场准备、营业和收摊查看不同主页，日常管理位置固定。顾客选商品并在购物车提交，交还平板，摊主按权限接手、收款、交货或挂起。挂起后可在待付款页继续。
FIRST VIEWPORT　横屏左侧分类、搜索和三至四列作品，右侧购物车和付款。窄屏底部悬浮购物车。领货券顶部取货号固定，左侧明细切配货，右侧金额和操作。后台侧栏稳定，主页随展会状态调整，收摊时核对现金、导出和备份。
FORM　用户已选定同一视觉体系内的具体方案，参照单平板概念稿与原项目页面直接实现，不另选方向。
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
