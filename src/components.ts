export interface Option {
  label: string;
  value: string;
}

export interface ComponentOption {
  name: string;
  label: string;
  type: 'select' | 'text' | 'checkbox';
  items?: Option[];
  placeholder?: string;
}

export interface ComponentItem {
  id: string;
  name: string;
  options?: ComponentOption[];
  template: string;
}

export interface ComponentSubCategory {
  subCategory: string;
  items: ComponentItem[];
}

export interface ComponentCategory {
  category: string;
  subCategories: ComponentSubCategory[];
}

const SURVIVAL_LEVELS = [
  { label: '0 (安全)', value: '0' }, { label: '1 (低危)', value: '1' },
  { label: '2 (中危)', value: '2' }, { label: '3 (高危)', value: '3' },
  { label: '4 (极危)', value: '4' }, { label: '5 (灭世)', value: '5' },
  { label: '宜居', value: 'habitable' }, { label: 'Aleph', value: 'aleph' },
  { label: '死区', value: 'deadzone' }, { label: '等待分级', value: 'waiting' },
  { label: '变化', value: 'changing' }, { label: '? (未知)', value: 'unknown' },
  { label: 'N/A (不适用)', value: 'na' }
];

const CREATURE_LEVELS = [
  { label: 'A', value: 'A' }, { label: 'B', value: 'B' },
  { label: 'C', value: 'C' }, { label: 'D', value: 'D' },
  { label: 'E', value: 'E' }, { label: 'F', value: 'F' },
  { label: '? (未知)', value: 'unknown' }, { label: 'N/A (不适用)', value: 'na' }
];

const OBJECT_LEVELS = [
  { label: 'I', value: 'I' }, { label: 'II', value: 'II' },
  { label: 'III', value: 'III' }, { label: 'IV', value: 'IV' },
  { label: 'V', value: 'V' }, { label: 'VI', value: 'VI' },
  { label: '? (未知)', value: 'unknown' }, { label: 'N/A (不适用)', value: 'na' }
];

export const COMPONENT_LIBRARY: ComponentCategory[] = [
  {
    category: '基础排版',
    subCategories: [
      {
        subCategory: '段落与标题',
        items: [
          { id: 'h3-title', name: '章节标题', template: `<div class="h3-title">章节标题</div>` },
          { id: 'sub-head', name: '子标题', template: `<div class="sub-head">子标题</div>` },
          { id: 'hr-divider', name: '分隔线', template: `<hr class="hr-divider">` }
        ]
      },
      {
        subCategory: '文本块',
        items: [
          { id: 'styled-quote', name: '引用块', template: `<div class="styled-quote">\n  <p>引用内容</p>\n</div>` },
          { id: 'lightblock', name: '色块', template: `<div class="lightblock">\n  <p>色块内容</p>\n</div>` },
          { id: 'ul', name: '无序列表', template: `<ul>\n  <li>列表项</li>\n</ul>` },
          { id: 'ol', name: '有序列表', template: `<ol>\n  <li>列表项</li>\n</ol>` }
        ]
      },
      {
        subCategory: '内联符号',
        items: [
          { id: 'face', name: '脸', template: `<span class="face-icon"><span class="eq">=</span><span class="mouth">)</span></span>` }
        ]
      }
    ]
  },
  {
    category: '数据与表格',
    subCategories: [
      {
        subCategory: '评级卡',
        items: [
          {
            id: 'rating-survival', name: '区域评级卡',
            options: [
              { name: 'level', label: '基础评级', type: 'select', items: SURVIVAL_LEVELS },
              { name: 'hazard', label: '附加危害', type: 'text', placeholder: '如 E, Ψ, G' },
              { name: 'isCorrection', label: '修正状态 (覆盖大字)', type: 'checkbox' }
            ],
            template: `<rating-card kind="survival" level="{{cssLevel}}" grade="{{grade}}" code="Region =) -0" name="{{name}}">\n  <r-row pct="0">安全</r-row>\n  <r-row pct="0">稳定</r-row>\n  <r-row pct="0">宜居</r-row>\n  <r-row pct="0">危险存在</r-row>\n</rating-card>`
          },
          {
            id: 'rating-creature', name: '生物评级卡',
            options: [
              { name: 'level', label: '基础评级', type: 'select', items: CREATURE_LEVELS },
              { name: 'isCorrection', label: '修正状态 (覆盖大字)', type: 'checkbox' }
            ],
            template: `<rating-card kind="creature" level="{{cssLevel}}" grade="{{grade}}" code="Entity 0" name="{{name}}">\n  <r-row pct="0">危险度</r-row>\n  <r-row pct="0">智力</r-row>\n  <r-row pct="0">体型</r-row>\n  <r-row pct="0">分布</r-row>\n</rating-card>`
          },
          {
            id: 'rating-object', name: '物品评级卡',
            options: [
              { name: 'level', label: '基础评级', type: 'select', items: OBJECT_LEVELS },
              { name: 'isCorrection', label: '修正状态 (覆盖大字)', type: 'checkbox' }
            ],
            template: `<rating-card kind="object" level="{{cssLevel}}" grade="{{grade}}" code="Object-0" name="{{name}}">\n  <r-row pct="0">危险度</r-row>\n  <r-row pct="0">实用性</r-row>\n  <r-row pct="0">稀有度</r-row>\n  <r-row pct="0">稳定性</r-row>\n</rating-card>`
          }
        ]
      },
      {
        subCategory: '表格与列表',
        items: [
          { id: 'wiki-table', name: '标准表格', template: `<table class="wiki-content-table">\n  <tr><th>表头 1</th><th>表头 2</th></tr>\n  <tr><td>数据 1</td><td>数据 2</td></tr>\n</table>` },
          { id: 'simple-list', name: '简单列表', template: `<ul class="simple-list">\n  <li>条目 1</li>\n  <li>条目 2</li>\n</ul>` }
        ]
      }
    ]
  },
  {
    category: '媒体与嵌入',
    subCategories: [
      {
        subCategory: '图片块',
        items: [
          { id: 'img-right', name: '右浮动图片块', template: `<div class="scp-image-block block-right">\n  <div class="image-wrap">\n    <img src="/local--files/图片名.png" alt="描述">\n  </div>\n  <div class="scp-image-caption">图片说明</div>\n</div>\n<div style="clear:both;"></div>` },
          { id: 'img-left', name: '左浮动图片块', template: `<div class="scp-image-block block-left">\n  <div class="image-wrap">\n    <img src="/local--files/图片名.png" alt="描述">\n  </div>\n  <div class="scp-image-caption">图片说明</div>\n</div>\n<div style="clear:both;"></div>` },
          { id: 'img-center', name: '居中图片块', template: `<div class="scp-image-block" style="margin: 0 auto;">\n  <div class="image-wrap">\n    <img src="/local--files/图片名.png" alt="描述">\n  </div>\n  <div class="scp-image-caption">图片说明</div>\n</div>` }
        ]
      }
    ]
  },
  {
    category: '交互与折叠',
    subCategories: [
      {
        subCategory: '无 JS 交互',
        items: [
          { id: 'css-modal', name: '纯 CSS 弹窗', template: `<input type="checkbox" id="modal-1" class="css-modal-toggle">\n\n<label for="modal-1" class="css-modal-trigger">点击查看提示</label>\n\n<div class="css-modal-overlay">\n  <label for="modal-1" style="position:absolute;inset:0;cursor:pointer;"></label>\n  <div class="css-modal-box" style="position:relative;z-index:1;">\n    <div class="css-modal-title">提示</div>\n    <div class="css-modal-content">\n      弹窗内容写在这里。\n    </div>\n    <div class="css-modal-actions">\n      <label for="modal-1" class="css-modal-btn primary">关闭</label>\n    </div>\n  </div>\n</div>` },
          { id: 'toggle-event', name: '声明式折叠', template: `<button data-fw-on="toggle|#panel|hidden" class="acc-btn">展开/收起</button>\n<div id="panel" class="hidden">这里是被折叠的内容。</div>` }
        ]
      },
      {
        subCategory: '布局容器',
        items: [
          { id: 'collapsible', name: '折叠块 (旧版)', template: `<div class="collapsible-block">\n  <div class="collapsible-block-folded">\n    <a class="collapsible-block-link" href="#">点击展开</a>\n  </div>\n  <div class="collapsible-block-unfolded" style="display:none;">\n    <div class="collapsible-block-unfolded-link">\n      <a class="collapsible-block-link" href="#">收起</a>\n    </div>\n    <div class="collapsible-block-content">\n      折叠内容\n    </div>\n  </div>\n</div>` },
          { id: 'tabs', name: '标签页', template: `<div class="wiki-tabs">\n  <ul class="wiki-tabs-nav">\n    <li class="active"><a href="#" data-tab="tab-1">标签 1</a></li>\n    <!-- 增加标签：复制上面一行，修改 data-tab 和文字 -->\n  </ul>\n  <div class="wiki-tabs-content">\n    <div class="wiki-tab-pane active" data-tab="tab-1">\n      内容 1\n    </div>\n    <!-- 增加面板：复制上面一行，修改 data-tab 与上方对应 -->\n  </div>\n</div>` }
        ]
      }
    ]
  },
  {
    category: '内容警告',
    subCategories: [
      {
        subCategory: '警告模板',
        items: [
          { id: 'warn-horror', name: '恐怖/惊悚警告', template: `<div class="tut-warn">\n  <strong>⚠️ 内容警告</strong><br>\n  本页包含恐怖/惊悚描写，可能引起不适。请谨慎阅读。\n</div>` },
          { id: 'warn-flash', name: '视觉闪烁警告', template: `<div class="tut-warn">\n  <strong>⚠️ 内容警告</strong><br>\n  本页包含快速闪烁画面，可能诱发光敏性癫痫。请谨慎阅读。\n</div>` },
          { id: 'warn-gore', name: '生理不适/血腥警告', template: `<div class="tut-warn">\n  <strong>⚠️ 内容警告</strong><br>\n  本页包含血腥/生理不适描写，可能引起不适。请谨慎阅读。\n</div>` },
          { id: 'warn-empty', name: '空警告块 (自定义)', template: `<div class="tut-warn">\n  <strong>⚠️ 内容警告</strong><br>\n  在这里填写自定义警告内容。\n</div>` }
        ]
      }
    ]
  }
];