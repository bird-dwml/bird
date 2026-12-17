/* ===== 主題風格選擇器 ===== */
(function(){
  var THEMES=[
    {id:"forest",name:"森系圖鑑",desc:"暖紙・深林綠・赭石（預設）",colors:["#d9b380","#7fae8e","#2e5a4c","#93aeb8"]},
    {id:"macaron",name:"馬卡龍",desc:"奶油粉彩・蜜桃粉紅薄荷",colors:["#ffc4a3","#f7a8b8","#a8dcc0","#a9cff2"]},
    {id:"milktea",name:"奶茶拿鐵",desc:"奶茶棕・焦糖・奶油",colors:["#e8b98a","#d99a76","#b5c4a3","#aebfc0"]},
    {id:"mistblue",name:"霧藍晨光",desc:"霧藍・灰藍・晨光黃",colors:["#f2d492","#9fc2e0","#a8d3c5","#b8c4e4"]},
    {id:"sakura",name:"櫻花粉霧",desc:"櫻粉・灰紫・奶白",colors:["#f6c6c0","#f2a9c4","#cdbfe6","#b8dcc8"]},
    {id:"inkgold",name:"墨夜金箔",desc:"深墨底・金箔點綴",colors:["#17161c","#c9a25e","#7fae94","#a08cc4"]}
  ];
  var btn=document.getElementById("themeBtn"),menu=document.getElementById("themeMenu");
  if(!btn||!menu)return;
  function current(){return document.documentElement.dataset.theme||"macaron"}
  function render(){
    var cur=current();
    menu.innerHTML="<h3>主題風格</h3>"+THEMES.map(function(t){
      return '<button type="button" class="themeOpt'+(t.id===cur?" on":"")+'" data-theme="'+t.id+'" role="menuitemradio" aria-checked="'+(t.id===cur)+'">'
        +'<span class="swatches">'+t.colors.map(function(c){return '<i style="background:'+c+'"></i>'}).join("")+'</span>'
        +'<span class="tMeta"><span class="tName">'+t.name+'</span><span class="tDesc">'+t.desc+'</span></span>'
        +'<span class="tCheck"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5 9.5 18 20 6.5"/></svg></span></button>';
    }).join("");
  }
  function close(){menu.classList.remove("open");btn.setAttribute("aria-expanded","false")}
  btn.addEventListener("click",function(e){
    e.stopPropagation();render();
    var open=menu.classList.toggle("open");
    btn.setAttribute("aria-expanded",open?"true":"false");
  });
  menu.addEventListener("click",function(e){
    var opt=e.target.closest(".themeOpt");if(!opt)return;
    var id=opt.dataset.theme;
    if(id==="macaron")delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme=id;
    try{localStorage.setItem("handdrawn-theme",id)}catch(err){}
    render();close();
  });
  document.addEventListener("click",function(e){if(!menu.contains(e.target))close()});
  document.addEventListener("keydown",function(e){if(e.key==="Escape")close()});
})();
