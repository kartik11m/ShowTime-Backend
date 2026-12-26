export const classics=['hands','grid','boxes','four','take']

export function setupClassic(mode,players,keys){
 if(!Array.isArray(players)||players.length!==2||players[0]===players[1]||!players.every(k=>keys.includes(k)))
   return 'Choose two different room members.'
 const size={grid:9,boxes:24,four:42}[mode]||0
 return {players,step:0,active:0,board:Array(size).fill(0),remaining:21,
   boxes:Array(9).fill(0),hands:{},deadline:Date.now()+120000}
}

function finish(game,winner){
 game.done=true
 game.result=winner||'tie'
 if(winner){
   game.points[winner]=150
   game.scores[winner]=(game.scores[winner]||0)+150
   if(game.scores[winner]>=game.target) game.winners=[winner]
 }
 return game
}

function line(board,index,width,length){
 for(const [dx,dy] of [[1,0],[0,1],[1,1],[1,-1]]){
   const cells=[index]
   for(const direction of [-1,1]){
     let x=index%width,y=Math.floor(index/width)
     while(true){
       x+=direction*dx
       y+=direction*dy
       const next=y*width+x
       if(x<0||x>=width||board[next]!==board[index]) break
       cells.push(next)
     }
   }
   if(cells.length>=length) return cells
 }
}

export function moveClassic(game,{action,value,step},key){
 const {players,board,mode,active,hands,boxes}=game
 if(action!=='move'||!players.includes(key)||!Number.isInteger(value)) return 'Invalid move.'
 if(mode==='hands'){
   if(hands[key]!==undefined||value<0||value>2) return 'Choice already locked or invalid.'
   hands[key]=value
   const [a,b]=players.map(k=>hands[k])
   if(a===undefined||b===undefined) return game
   return finish(game,a===b?null:players[(a-b+3)%3===1?0:1])
 }
 if(players[active]!==key||step!==game.step) return 'Wait for your turn.'
 let again=false
 if(mode==='take'){
   if(value<1||value>3||value>game.remaining) return 'Invalid count.'
   game.remaining-=value
   if(!game.remaining) return finish(game,key)
 }else{
   let index=value
   if(mode==='four'){
     if(value<0||value>6) return 'Invalid column.'
     while(index+7<42&&!board[index+7]) index+=7
   }
   if(board[index]!==0) return 'Pick an open space.'
   board[index]=active+1
   if(mode==='boxes'){
     // Horizontal edges first (4 rows of 3), then vertical (3 rows of 4).
     for(let i=0;i<9;i++){
       const left=12+i+Math.floor(i/3)
       if(!boxes[i]&&board[i]&&board[i+3]&&board[left]&&board[left+1]){
         boxes[i]=active+1
         again=true
       }
     }
     if(boxes.every(Boolean)) return finish(game,players[boxes.filter(n=>n===1).length>=5?0:1])
   }else{
     const cells=mode==='grid'?line(board,index,3,3):line(board,index,7,4)
     if(cells){
       game.line=cells
       return finish(game,key)
     }
     if(board.every(Boolean)) return finish(game,null)
   }
 }
 if(!again) game.active=1-active
 game.step++
 game.deadline=Date.now()+120000
 return game
}
