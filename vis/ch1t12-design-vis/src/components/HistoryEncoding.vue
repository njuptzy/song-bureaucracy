<template>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="1595.23 885 218.49 139.33" preserveAspectRatio="none" role="img" aria-label="编码信息"><text transform="translate(1613.37 913.91)" style="font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;;fill: #563905;;font-size: 13.55px;;font-family:TimelineFZ,serif;"><tspan x="0" y="0" style=";font-family:TimelineFZ,serif;">编码信息</tspan></text>
  <g>
    <path d="M1739.59,896.55l11.95,5.84c.3.15.64-.07.64-.4v-11.69c0-.33-.35-.55-.64-.4l-11.95,5.84c-.33.16-.33.64,0,.8Z" style="fill: #351704;;stroke-width: 0px;;opacity: .3;" />
    <path d="M1739.59,896.55l11.95,5.84c.3.15.64-.07.64-.4v-11.69c0-.33-.35-.55-.64-.4l-11.95,5.84c-.33.16-.33.64,0,.8Z" style="stroke-miterlimit: 10;;fill: none;;stroke-width: .75px;;stroke: #756156;" />
  </g>
  <path d="M1774.92,895.75l-11.95-5.84c-.3-.15-.64.07-.64.4v11.69c0,.33.35.55.64.4l11.95-5.84c.33-.16.33-.64,0-.8Z" style="fill: #351704;;opacity: .6;;stroke-width: 0px;" />
  <path d="M1774.92,895.75l-11.95-5.84c-.3-.15-.64.07-.64.4v11.69c0,.33.35.55.64.4l11.95-5.84c.33-.16.33-.64,0-.8Z" style="stroke-miterlimit: 10;;fill: none;;stroke-width: .75px;;stroke: #756156;" />
  <polyline points="1606.5 909.51 1595.23 909.51 1595.23 1024.33 1813.72 1024.33 1813.72 909.51 1672.47 909.51" style="stroke-miterlimit: 10;;fill: none;;stroke: #563905;;stroke-width: 1px;" />
  <text transform="translate(1600.81 1005.07)" style="font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;;fill: #563905;;font-size: 8.6px;;font-family:TimelineFZ,serif;"><tspan x="0" y="0" style=";font-family:TimelineFZ,serif;">数据来源:</tspan></text>
  <text transform="translate(1600.81 1017.87)" style="font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;;fill: #563905;;font-size: 8.6px;;font-family:TimelineFZ,serif;"><tspan x="0" y="0" style=";font-family:TimelineFZ,serif;">作者信息：</tspan></text>
  <text transform="translate(1700.94 1017.49)" style="font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;;fill: #563905;;font-size: 7px;;font-family:TimelineFZ,serif;"><tspan x="0" y="0" style=";font-family:TimelineFZ,serif;">北京大学可视化与可视分析实验室</tspan></text>
  <text transform="translate(1646.44 1017.49)" style="font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;;fill: #563905;;font-size: 7px;;font-family:TimelineFZ,serif;"><tspan x="0" y="0" style=";font-family:TimelineFZ,serif;">北京大学历史系</tspan></text>
  <text transform="translate(1643.97 1005.64)" style="font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;;fill: #563905;;font-size: 8.6px;;font-family:TimelineFZ,serif;"><tspan x="0" y="0" style=";font-family:TimelineFZ,serif;">《宋代官制辞典》</tspan></text>
  <text transform="translate(1714.83 1005.64)" style="font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;;fill: #563905;;font-size: 8.6px;;font-family:TimelineFZ,serif;"><tspan x="0" y="0" style=";font-family:TimelineFZ,serif;">《宋史》</tspan></text>
  <line x1="1607.67" y1="994.17" x2="1802.55" y2="994.17" style="stroke-miterlimit: 10;;fill: none;;stroke: #563905;;stroke-width: .49px;" />
  <g>
    <rect x="1799.32" y="889.63" width="13.99" height="13.99" style="fill: #351704;;stroke-width: 0px;;opacity: .3;" />
    <rect x="1799.32" y="889.63" width="13.99" height="13.99" style="stroke-miterlimit: 10;;fill: none;;stroke-width: .75px;;stroke: #756156;" />
    <line x1="1802.31" y1="896.63" x2="1810.31" y2="896.63" style="stroke-miterlimit: 10;;fill: none;;stroke: #351704;" />
  </g>
  <g>
    <line x1="1788.94" y1="900.63" x2="1788.94" y2="892.63" style="stroke-miterlimit: 10;;fill: none;;stroke: #351704;" />
    <rect x="1781.87" y="889.63" width="13.99" height="13.99" style="fill: #351704;;stroke-width: 0px;;opacity: .3;" />
    <rect x="1781.87" y="889.63" width="13.99" height="13.99" style="stroke-miterlimit: 10;;fill: none;;stroke-width: .75px;;stroke: #756156;" />
    <line x1="1785.06" y1="896.63" x2="1793.06" y2="896.63" style="stroke-miterlimit: 10;;fill: none;;stroke: #351704;" />
  </g>
  <g v-for="(item,i) in legendItems" :key="item.name" :transform="`translate(${1607+(i%2)*100} ${922+Math.floor(i/2)*23})`">
  <image v-if="item.name!=='quota'" :href="glyphAsset(item.name)" x="0" y="0" width="18" height="18"/>
  <text v-if="item.letter" x="8.9" y="14.4" text-anchor="middle" fill="#f4eedc" font-size="5" font-family="TimelineFZ,serif">{{item.letter}}</text>
  <g v-if="item.name==='quota'" fill="#563905"><rect x="3" y="6" width="4" height="8"/><rect x="11" y="1" width="4" height="13"/><circle cx="5" cy="15" r="2" fill="#f4eedc" stroke="#563905"/><circle cx="13" cy="15" r="2" fill="#f4eedc" stroke="#563905"/></g>
  <text x="24" y="12.5" fill="#563905" font-size="10" font-family="TimelineFZ,serif">{{item.label}}</text>
</g></svg>
</template>
<script setup>
const legendItems=[{name:'institution',label:'机构'},{name:'clerk',label:'吏'},{name:'assignment',label:'差遣官',letter:'差'},{name:'functional',label:'职事官',letter:'职'},{name:'rank',label:'阶官',letter:'阶'},{name:'quota',label:'员额'}];
const assets=import.meta.glob('../assets/latest-timeline/*.svg',{eager:true,query:'?url',import:'default'});
const glyphAsset=name=>assets[`../assets/latest-timeline/${name}.svg`];
</script>
