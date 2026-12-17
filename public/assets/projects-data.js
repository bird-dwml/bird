/* 專案資產模型：variants[] 為多風格變體（每變體含立繪/剪影/深度圖/三視圖；
   views=合翅列印版、viewsSpread=展翅綁骨版，兩組分開保存；每面為 {image,silhouette,depth}，剪影/深度圖為該面自動衍生，相容舊字串格式），
   頂層 portrait/silhouette/style 為舊欄位相容（= 第一個變體）。
   species：形態核對狀態與來源（自動接單查 Wiki 後填入 features/wiki/verified）。
   qr：動畫觀看頁連結（未建置時 url 空字串、status 規劃中）。
   trashed_assets：回收筒軟刪除標記（只標記不刪檔；還原單到達時移除對應條目與
   rig/qr 物件內的 trashed/trash_id/deleted_at/orphan_downstream 欄位）。 */
window.PROJECTS=[
 {name:"藍腹鷴",trashed:true,trash_id:"mxr8l1addp8d7",deleted_at:"2026-12-17T07:27:12.325Z",style:"natural-history",
  portrait:window.PHEASANT_PORTRAIT,original:window.PHEASANT_ORIGINAL,
  originals:[{src:window.PHEASANT_ORIGINAL,label:"主圖",role:"main"}],
  silhouette:window.PHEASANT_SILHOUETTE,sheet:"",
  actions:["待機","走路","游泳","理毛","拍翅","飛行"],
  variants:[{style:"natural-history",portrait:window.PHEASANT_PORTRAIT,
    silhouette:window.PHEASANT_SILHOUETTE,depth:window.PHEASANT_DEPTH,
    views:{front:"",back:"",side:""},viewsSpread:{front:"",back:"",side:""}}],
  species:{scientific:"Lophura swinhoii",wiki:"",features:[],verified:false},
  qr:{url:"",status:"規劃中"}},
 {name:"小水鴨",trashed:true,trash_id:"mxr8l7zp5gke6",deleted_at:"2026-12-17T07:27:21.013Z",style:"natural-history",
  portrait:window.TEAL_PORTRAIT,original:window.TEAL_ORIGINAL,
  originals:[{src:window.TEAL_ORIGINAL,label:"主圖",role:"main"}],
  silhouette:window.TEAL_SILHOUETTE,sheet:window.HANDDRAWN_SHEET,
  actions:["待機","走路","游泳","理毛","拍翅","飛行"],
  variants:[{style:"natural-history",portrait:window.TEAL_PORTRAIT,
    silhouette:window.TEAL_SILHOUETTE,depth:window.TEAL_DEPTH,
    views:{front:"",back:"",side:""},viewsSpread:{front:"",back:"",side:""}}],
  species:{scientific:"Anas crecca",wiki:"",features:[],verified:false},
  qr:{url:"",status:"規劃中"}},
 {name:"東方白鸛",trashed:true,trash_id:"mxr8lgo7hij0y",deleted_at:"2026-12-17T07:27:32.263Z",style:"chibi-figure-watercolor",
  portrait:window.STORK_PORTRAIT,original:window.STORK_ORIGINAL,
  originals:[{src:window.STORK_ORIGINAL,label:"IMG_1976.JPG",role:"main"},
             {src:window.STORK_ORIGINAL2,label:"IMG_1888.JPG",role:"reference"},
             {src:window.STORK_ORIGINAL3,label:"IMG_1948.JPG",role:"reference"}],
  silhouette:window.STORK_SILHOUETTE,sheet:"",
  actions:["飛行"],
  variants:[{style:"chibi-figure-watercolor",portrait:window.STORK_PORTRAIT,
    silhouette:window.STORK_SILHOUETTE,depth:window.STORK_DEPTH,
    views:{front:"",back:"",side:""},viewsSpread:{front:"",back:"",side:""}}],
  species:{scientific:"Ciconia boyciana",
    wiki:"https://en.wikipedia.org/wiki/Oriental_stork",
    features:["全身白色（頭、頸、胸、腹、翼覆羽）","黑色飛羽集中於摺翼後半與尾端，黑白強烈對比","喙黑色、長直而尖（非紅喙）","眼周紅色裸皮、虹膜淡粉白","下頸長矛狀蓬鬆羽","腳鮮紅色"],
    verified:true},
  qr:{url:"",status:"規劃中"}}
];
